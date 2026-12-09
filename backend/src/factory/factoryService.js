const crypto = require('crypto')
const { supabase } = require('../database/supabaseClient')
const { parseFactoryWorkbook, normalizeName } = require('./factoryWorkbookParser')

function checkDb(result, label) {
  if (result.error) {
    const error = new Error(`${label}: ${result.error.message}`)
    error.code = result.error.code
    if (result.error.code === '23505') error.status = 409
    else if (result.error.code === '23503' || result.error.code === '23514') error.status = 400
    throw error
  }
  return result.data
}

async function roleMappingObject() {
  const result = await supabase.from('factory_designation_role_mappings').select('designation_normalized,primary_role,active')
  const rows = checkDb(result, 'Could not read factory role mappings') || []
  return Object.fromEntries(rows.filter((row) => row.active).map((row) => [row.designation_normalized, row.primary_role]))
}

async function buildWorkbookPreview(buffer, sourceName) {
  const [mapping, existingResult] = await Promise.all([
    roleMappingObject(),
    supabase.from('factory_employees').select('id,employee_code,full_name,normalized_name,department_id').limit(5000),
  ])
  const existing = checkDb(existingResult, 'Could not check for existing factory employees') || []
  const preview = await parseFactoryWorkbook(buffer, mapping, existing)
  preview.source_name = String(sourceName || 'factory-register.xlsx').slice(0, 240)
  preview.role_mapping_hash = crypto.createHash('sha256').update(JSON.stringify(Object.entries(mapping).sort(([a],[b])=>a.localeCompare(b)))).digest('hex')
  const previousImport = await supabase.from('factory_import_batches').select('id').eq('file_hash',preview.file_hash).maybeSingle()
  if (previousImport.error && previousImport.error.code!=='PGRST116') checkDb(previousImport,'Could not check prior workbook imports')
  preview.previous_import_batch_id = previousImport.data?.id || null
  preview.already_imported = Boolean(previousImport.data?.id)
  if (preview.already_imported) preview.duplicate_candidates = []
  preview.existing_employee_count_checked = existing.length
  preview.role_mappings = mapping
  preview.warnings = []
  if (preview.counts.named_employee_rows !== 73) preview.warnings.push(`Expected 73 numbered, named personnel rows from the supplied register; parser found ${preview.counts.named_employee_rows}. Review the sheet preview before committing.`)
  if (preview.ignored_sheets.length) preview.warnings.push(`No machine/work-area rows were parsed from: ${preview.ignored_sheets.join(', ')}.`)
  if (preview.unmapped_designations.length) preview.warnings.push(`Map these designations before committing: ${preview.unmapped_designations.join(', ')}.`)
  return preview
}

function makeCommitPayload(preview, decisions, actorId) {
  const candidates = preview.duplicate_candidates || []
  const normalizedDecisions = decisions && typeof decisions === 'object' && !Array.isArray(decisions) ? decisions : {}
  const unanswered = candidates.filter((candidate) => !['same','different'].includes(normalizedDecisions[candidate.id]))
  if (unanswered.length) {
    const error = new Error(`Resolve all ${unanswered.length} possible duplicate decision(s) before importing.`)
    error.status = 400
    throw error
  }
  if (preview.unmapped_designations?.length) {
    const error = new Error(`Add role mappings for: ${preview.unmapped_designations.join(', ')}.`)
    error.status = 400
    throw error
  }
  const employees = preview.employees
  const parent = employees.map((_, index) => index)
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] } return x }
  const union = (a, b) => { const pa = find(a); const pb = find(b); if (pa !== pb) parent[pb] = pa }
  const indexBySource = new Map(employees.map((employee, index) => [`${employee.source_sheet}:${employee.source_row}`, index]))
  const existingByRoot = new Map()
  for (const candidate of candidates) {
    if (normalizedDecisions[candidate.id] !== 'same') continue
    const rowIndexes = candidate.rows.map((row) => indexBySource.get(`${row.source_sheet}:${row.source_row}`)).filter((index) => index !== undefined)
    if (rowIndexes.length > 1) rowIndexes.slice(1).forEach((index) => union(rowIndexes[0], index))
    if (candidate.existing_employee && rowIndexes.length) {
      const root = find(rowIndexes[0])
      const prior = existingByRoot.get(root)
      if (prior && prior.id !== candidate.existing_employee.id) {
        const error = new Error('A workbook row was marked as the same person as more than one existing employee. Resolve the name in the employee master first.')
        error.status = 400
        throw error
      }
      existingByRoot.set(root, candidate.existing_employee)
    }
  }
  // Union roots may have changed after an existing match was recorded.
  const existingByFinalRoot = new Map()
  for (const [root, existing] of existingByRoot) {
    const finalRoot = find(root)
    const previous = existingByFinalRoot.get(finalRoot)
    if (previous && previous.id !== existing.id) {
      const error = new Error('Conflicting same-person choices point to different existing employees.')
      error.status = 400
      throw error
    }
    existingByFinalRoot.set(finalRoot, existing)
  }

  const canonicalByRoot = new Map()
  const canonicalEmployees = []
  employees.forEach((employee, index) => {
    const root = find(index)
    if (!canonicalByRoot.has(root)) {
      const existing = existingByFinalRoot.get(root)
      const canonical = { ...employee, existing_employee_id: existing?.id || null }
      canonicalByRoot.set(root, canonical)
      canonicalEmployees.push(canonical)
    }
  })
  const importRows = employees.map((employee, index) => {
    const root = find(index)
    const canonical = canonicalByRoot.get(root)
    return {
      source_sheet: employee.source_sheet,
      source_row: employee.source_row,
      source_raw_text: employee.source_row_text,
      canonical_source_sheet: canonical.source_sheet,
      canonical_source_row: canonical.source_row,
      decision: canonical.source_sheet === employee.source_sheet && canonical.source_row === employee.source_row
        ? (canonical.existing_employee_id ? 'same_person' : 'imported') : 'same_person',
    }
  })
  for (const vacancy of preview.vacancies) importRows.push({
    source_sheet: vacancy.source_sheet,
    source_row: vacancy.source_row,
    source_raw_text: vacancy.source_raw_text,
    decision: 'vacancy',
  })
  return {
    file_hash: preview.file_hash,
    source_name: preview.source_name,
    departments: preview.departments,
    machines: preview.machines,
    employees: canonicalEmployees,
    import_rows: importRows,
    decisions: normalizedDecisions,
    counts: { ...preview.counts, imported_employee_records: canonicalEmployees.length },
  }
}

async function commitWorkbook(preview, decisions, actorId) {
  const payload = makeCommitPayload(preview, decisions, actorId)
  const result = await supabase.rpc('factory_commit_workbook_import', { p_actor_id: actorId, p_payload: payload })
  if (!result.error) return result.data
  // A concurrent retry of the same file hash is idempotent too.
  if (result.error.code === '23505') {
    const previous = await supabase.from('factory_import_batches').select('id').eq('file_hash', preview.file_hash).maybeSingle()
    if (!previous.error && previous.data?.id) return { import_batch_id: previous.data.id, already_imported: true }
  }
  const error = new Error(result.error.message || 'Factory workbook import failed.')
  error.code = result.error.code
  error.status = result.error.code === '42501' ? 403 : 400
  throw error
}

function makeFileHash(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex') }

async function updateRoleMapping(designation, primaryRole, actorId) {
  const allowed = new Set(['operator','helper','supervisor','staff','other'])
  const label = String(designation || '').trim().replace(/\s+/g, ' ')
  if (!label || label.length > 100 || !allowed.has(primaryRole)) {
    const error = new Error('Enter a designation and choose a valid primary role.')
    error.status = 400
    throw error
  }
  const normalized = normalizeName(label)
  const result = await supabase.from('factory_designation_role_mappings').upsert({ designation_normalized: normalized, designation: label, primary_role: primaryRole, active: true, updated_by: actorId, updated_at: new Date().toISOString() }, { onConflict: 'designation_normalized' }).select().single()
  return checkDb(result, 'Could not save the designation mapping')
}

module.exports = { checkDb, roleMappingObject, buildWorkbookPreview, makeCommitPayload, commitWorkbook, makeFileHash, updateRoleMapping }
