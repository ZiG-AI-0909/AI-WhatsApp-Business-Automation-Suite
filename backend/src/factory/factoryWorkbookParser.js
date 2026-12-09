const ExcelJS = require('exceljs')

function cellText(cell) {
  const value = cell?.value
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') {
    if (value.text) return String(value.text).trim()
    if (value.richText) return value.richText.map((part) => part.text || '').join('').trim()
    if ('result' in value && value.result !== null && value.result !== undefined) return String(value.result).trim()
  }
  return String(value).trim()
}

function normalizeName(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('en-IN').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ')
}

function departmentCode(name) {
  const code = normalizeName(name).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').toUpperCase()
  return code.slice(0, 28) || 'DEPARTMENT'
}

function valueOf(row, column) { return column ? cellText(row.getCell(column)) : '' }

function findTableHeader(sheet, expression) {
  for (let rowNumber = 1; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    for (let column = 1; column <= sheet.columnCount; column += 1) {
      if (expression.test(cellText(row.getCell(column)))) return { rowNumber, row }
    }
  }
  return null
}

function collectMachines(sheet, deptCode, departmentName, sourceSheet) {
  const header = findTableHeader(sheet, /machine\s*\/\s*(?:work\s*)?area\s*no\.?/i)
  if (!header) return []
  const headers = new Map()
  for (let c = 1; c <= sheet.columnCount; c += 1) headers.set(normalizeName(cellText(header.row.getCell(c))), c)
  const numberColumn = [...headers].find(([text]) => /machine (?:work )?area no/.test(text))?.[1] || 1
  const descriptionColumn = [...headers].find(([text]) => /machine work area description/.test(text))?.[1] || 2
  const statusColumn = [...headers].find(([text]) => /machine area status/.test(text))?.[1] || 3
  const machines = []
  for (let r = header.rowNumber + 1; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r)
    const number = valueOf(row, numberColumn)
    if (/shift\s*[- ]wise\s*staff/i.test(number) || /shift\s*[- ]wise\s*staff/i.test(row.values.map((v) => String(v || '')).join(' '))) break
    const description = valueOf(row, descriptionColumn)
    if (!number || !description || /^important notes?$/i.test(number)) continue
    const status = valueOf(row, statusColumn)
    const machineNo = number.replace(/^(?:machine|cnc machine)\s*/i, '').trim() || number
    const capacityMatch = description.match(/\((\d+(?:\.\d+)?)\s*(kg|g|tonnes?)\)/i) || description.match(/\b(\d+(?:\.\d+)?)\s*(kg|g|tonnes?)\b/i)
    const kind = /work area|area/i.test(number) ? 'work_area' : 'machine'
    machines.push({
      department_code: deptCode,
      department_name: departmentName,
      machine_no: machineNo,
      name: description,
      machine_type: null,
      capacity: capacityMatch ? Number(capacityMatch[1]) : null,
      capacity_unit: capacityMatch ? capacityMatch[2].toLowerCase() : null,
      kind,
      operational_status: /under\s*maintenance/i.test(status) ? 'under_maintenance' : /running/i.test(status) ? 'running' : /idle/i.test(status) ? 'idle' : 'not_specified',
      maintenance_notes: /under\s*maintenance/i.test(status) ? status : null,
      source_sheet: sourceSheet,
      source_row: r,
      source_raw_text: [number, description, status].filter(Boolean).join(' | '),
    })
  }
  return machines
}

function collectCncMachines(sheet, deptCode, departmentName, sourceSheet) {
  const machines = []
  for (let r = 1; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r)
    const found = []
    for (const firstColumn of [1, 4, 7, 10]) {
      const match = cellText(row.getCell(firstColumn)).match(/^MACHINE\s+(\d+)$/i)
      if (!match) continue
      const firstShift = cellText(sheet.getRow(r + 1).getCell(firstColumn)).replace(/^First:\s*/i, '').trim()
      const secondShift = cellText(sheet.getRow(r + 2).getCell(firstColumn)).replace(/^Second:\s*/i, '').trim()
      const isMaintenance = /^under\s+maintenance$/i.test(firstShift)
      const isAuto = /^auto\s+machine$/i.test(firstShift)
      const isNamedOperator = Boolean(firstShift) && !/^(no operator|not assigned|not provided)$/i.test(firstShift) && !isMaintenance && !isAuto
      const raw = [firstShift && `First: ${firstShift}`, secondShift && `Second: ${secondShift}`].filter(Boolean).join(' | ')
      found.push({
        department_code: deptCode,
        department_name: departmentName,
        machine_no: match[1],
        name: `CNC Machine ${match[1]}`,
        machine_type: isAuto ? 'Auto Machine' : null,
        capacity: null,
        capacity_unit: null,
        kind: 'machine',
        operational_status: isMaintenance ? 'under_maintenance' : isNamedOperator ? 'running' : 'not_specified',
        maintenance_notes: isMaintenance ? 'Marked Under Maintenance in the First Shift machine board.' : null,
        source_sheet: sourceSheet,
        source_row: r,
        source_raw_text: raw,
      })
    }
    machines.push(...found)
  }
  return machines
}

function employmentStatus(rawName, rawStatus) {
  if (/\(\s*p\s*\)\s*$/i.test(rawName) || /^permanent$/i.test(rawStatus)) return 'permanent'
  if (/^temporary$/i.test(rawStatus)) return 'temporary'
  if (/^contract$/i.test(rawStatus)) return 'contract'
  return 'unspecified'
}

function collectEmployees(sheet, deptCode, departmentName, sourceSheet, roleMappings) {
  const header = findTableHeader(sheet, /^s\.?\s*no\.?$/i)
  if (!header) return { employees: [], vacancies: [] }
  const columns = new Map()
  for (let c = 1; c <= sheet.columnCount; c += 1) columns.set(normalizeName(cellText(header.row.getCell(c))), c)
  const col = (re, fallback) => [...columns].find(([text]) => re.test(text))?.[1] || fallback
  const shiftCol = col(/^shift$/, 2)
  const assignmentCol = col(/machine area assignment/, 3)
  const designationCol = col(/designation role/, 4)
  const nameCol = col(/employee name/, 5)
  const statusCol = col(/employment status/, 6)
  const employees = []
  const vacancies = []
  for (let r = header.rowNumber + 1; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r)
    const serial = valueOf(row, 1)
    if (!/^\d+$/.test(serial)) break
    const shiftRaw = valueOf(row, shiftCol)
    const assignment = valueOf(row, assignmentCol)
    const designation = valueOf(row, designationCol)
    const rawName = valueOf(row, nameCol)
    const statusRaw = valueOf(row, statusCol)
    const rawSource = [serial, shiftRaw, assignment, designation, rawName, statusRaw].join(' | ')
    if (!rawName || /vacant/i.test(statusRaw)) {
      vacancies.push({ source_sheet: sourceSheet, source_row: r, designation, shift: shiftRaw, source_raw_text: rawSource })
      continue
    }
    const fullName = rawName.replace(/\s*\(\s*p\s*\)\s*$/i, '').trim().replace(/\s+/g, ' ')
    const mapping = roleMappings[normalizeName(designation)] || null
    const shift = /^first shift$/i.test(shiftRaw) ? 'FIRST' : /^second shift$/i.test(shiftRaw) ? 'SECOND' : null
    employees.push({
      full_name: fullName,
      normalized_name: normalizeName(fullName),
      department_code: deptCode,
      department_name: departmentName,
      designation,
      primary_role: mapping,
      employment_status: employmentStatus(rawName, statusRaw),
      shift_code: shift,
      shift_raw: shiftRaw,
      source_sheet: sourceSheet,
      source_row: r,
      source_raw_text: rawName,
      source_row_text: rawSource,
      source_assignment_note: assignment || null,
      mapping_missing: !mapping,
    })
  }
  return { employees, vacancies }
}

function editDistance(left, right) {
  const a = Array.from(left)
  const b = Array.from(right)
  let previous = b.map((_, index) => index + 1)
  previous.unshift(0)
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i]
    for (let j = 1; j <= b.length; j += 1) current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    previous = current
  }
  return previous[b.length]
}

function jaroWinkler(left, right) {
  if (left === right) return 1
  const a = Array.from(left)
  const b = Array.from(right)
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1)
  const aMatched = new Array(a.length).fill(false)
  const bMatched = new Array(b.length).fill(false)
  let matches = 0
  for (let i = 0; i < a.length; i += 1) {
    for (let j = Math.max(0, i - range); j < Math.min(i + range + 1, b.length); j += 1) {
      if (bMatched[j] || a[i] !== b[j]) continue
      aMatched[i] = true
      bMatched[j] = true
      matches += 1
      break
    }
  }
  if (!matches) return 0
  let cursor = 0
  let transpositions = 0
  for (let i = 0; i < a.length; i += 1) {
    if (!aMatched[i]) continue
    while (!bMatched[cursor]) cursor += 1
    if (a[i] !== b[cursor]) transpositions += 1
    cursor += 1
  }
  const jaro = (matches / a.length + matches / b.length + (matches - transpositions / 2) / matches) / 3
  let prefix = 0
  while (prefix < Math.min(4, a.length, b.length) && a[prefix] === b[prefix]) prefix += 1
  return jaro + prefix * 0.1 * (1 - jaro)
}

function looksSimilar(left, right) {
  const a = normalizeName(left)
  const b = normalizeName(right)
  const distance = editDistance(a, b)
  const threshold = Math.max(1, Math.floor(Math.max(a.length, b.length) * 0.16))
  if (distance <= threshold && Math.min(a.length, b.length) >= 5) return true
  const aTokens = a.split(' ')
  const bTokens = b.split(' ')
  for (const x of aTokens) for (const y of bTokens) {
    if (x === y && x.length >= 5) return true
    if (Math.min(x.length, y.length) >= 5 && jaroWinkler(x, y) >= 0.88) return true
  }
  return jaroWinkler(a.replace(/\s/g, ''), b.replace(/\s/g, '')) >= 0.9
}

function buildDuplicateCandidates(employees, existing = []) {
  const candidates = []
  const byName = new Map()
  employees.forEach((employee, index) => {
    const list = byName.get(employee.normalized_name) || []
    list.push(index)
    byName.set(employee.normalized_name, list)
  })
  for (const [name, indices] of byName) {
    if (indices.length > 1) candidates.push({
      id: `exact:${name}`,
      match_type: 'exact',
      rows: indices.map((i) => employees[i]),
      message: 'The same normalized name appears more than once in this workbook. Confirm whether these rows refer to one person or different people.',
    })
  }
  for (let i = 0; i < employees.length; i += 1) {
    for (let j = i + 1; j < employees.length; j += 1) {
      const a = employees[i]
      const b = employees[j]
      if (a.normalized_name === b.normalized_name) continue
      if (!looksSimilar(a.full_name, b.full_name)) continue
      const id = `fuzzy:${[`${a.source_sheet}:${a.source_row}`, `${b.source_sheet}:${b.source_row}`].sort().join('|')}`
      candidates.push({ id, match_type: 'possible', rows: [a, b], message: 'These names look similar. They will not be merged unless you confirm they are the same person.' })
    }
  }
  for (const person of existing) {
    const normalized = person.normalized_name || normalizeName(person.full_name)
    for (const employee of employees) {
      if (employee.normalized_name === normalized) {
        candidates.push({ id: `existing:${person.id}:${employee.source_sheet}:${employee.source_row}`, match_type: 'exact_existing', existing_employee: person, rows: [employee], message: 'This name already exists in the factory employee master.' })
      } else {
        if (looksSimilar(employee.full_name, person.full_name)) candidates.push({ id: `existing_possible:${person.id}:${employee.source_sheet}:${employee.source_row}`, match_type: 'possible_existing', existing_employee: person, rows: [employee], message: 'This name may match an existing employee. Confirm before importing.' })
      }
    }
  }
  return candidates
}

async function parseFactoryWorkbook(buffer, roleMappings = {}, existingEmployees = []) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  const departments = []
  const machines = []
  const employees = []
  const vacancies = []
  const ignoredSheets = []
  for (const sheet of workbook.worksheets) {
    if (/^summary$/i.test(sheet.name)) continue
    let departmentName = sheet.name.replace(/\s+/g, ' ').trim()
    const titleText = cellText(sheet.getCell('A1'))
    if (departmentName.length === 31) {
      const titleDepartment = titleText.match(/[—–-]\s*([^—–-]+)$/)?.[1]?.trim()
      if (titleDepartment && titleDepartment.length > departmentName.length) {
        departmentName = titleDepartment.toLocaleLowerCase('en-IN').replace(/\b\p{L}/gu, (letter) => letter.toLocaleUpperCase('en-IN')).replace(/\bCnc\b/g,'CNC')
      }
    }
    const code = departmentCode(departmentName)
    departments.push({ code, name: departmentName, sort_order: departments.length })
    const machineRows = /^cnc department$/i.test(departmentName)
      ? collectCncMachines(sheet, code, departmentName, sheet.name)
      : collectMachines(sheet, code, departmentName, sheet.name)
    const parsedPeople = collectEmployees(sheet, code, departmentName, sheet.name, roleMappings)
    machines.push(...machineRows)
    employees.push(...parsedPeople.employees)
    vacancies.push(...parsedPeople.vacancies)
    if (!machineRows.length) ignoredSheets.push(sheet.name)
  }
  const cncMachines = machines.filter((machine) => /^CNC Department$/i.test(machine.department_name))
  const allRows = employees.map((employee) => ({ ...employee, source_kind: 'employee' }))
  vacancies.forEach((vacancy) => allRows.push({ ...vacancy, source_kind: 'vacancy', department_code: departments.find((d) => d.name === vacancy.source_sheet)?.code || null }))
  const fileHash = require('crypto').createHash('sha256').update(buffer).digest('hex')
  const duplicateCandidates = buildDuplicateCandidates(employees, existingEmployees)
  return {
    source_name: null,
    file_hash: fileHash,
    departments,
    machines,
    employees,
    vacancies,
    cnc_board: { machine_count: cncMachines.length, under_maintenance: cncMachines.filter((m) => m.operational_status === 'under_maintenance').map((m) => m.machine_no), auto_machines: cncMachines.filter((m) => m.machine_type).map((m) => m.machine_no) },
    duplicate_candidates: duplicateCandidates,
    unmapped_designations: [...new Set(employees.filter((e) => e.mapping_missing).map((e) => e.designation))],
    unspecified_shifts: employees.filter((e) => !e.shift_code).map((e) => ({ name: e.full_name, department: e.department_name, source_sheet: e.source_sheet, source_row: e.source_row, raw_shift: e.shift_raw })),
    counts: { departments: departments.length, machines: machines.length, named_employee_rows: employees.length, permanent: employees.filter((e) => e.employment_status === 'permanent').length, unspecified_employment: employees.filter((e) => e.employment_status === 'unspecified').length, vacancies: vacancies.length, duplicate_candidates: duplicateCandidates.length, unmapped_designations: [...new Set(employees.filter((e) => e.mapping_missing).map((e) => e.designation))].length },
    ignored_sheets: ignoredSheets,
    rows: allRows,
  }
}

module.exports = { parseFactoryWorkbook, normalizeName, departmentCode, buildDuplicateCandidates }
