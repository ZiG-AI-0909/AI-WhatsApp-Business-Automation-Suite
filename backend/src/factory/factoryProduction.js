'use strict'

const { nvidiaVisionCompletion } = require('../ai/nvidiaVisionClient')

const HEADER_FIELDS = ['date','head','die','mc_no','shift','cone','mandrel','od','id','size','pipe_length','weight_per_pipe_kg','end_thickness_min','end_thickness_max','barrel_thickness_min','barrel_thickness_max','product_note','operator','cutter_man','batch_no']
const FOOTER_FIELDS = ['previous_production','production_today','total_production']
const CHECK_FIELDS = ['pinhole','spider_line','deep_line','wavines','vacuum_bubbles','crack_depression','black_spot_dust']
const PROMPT = `You are transcribing a handwritten Sudarshan Extrusions Pvt Ltd production sheet, form SEPL/PROD-01/F/04. Return ONLY strict JSON. Do not infer or repair anything. For every field return {"value": value-or-null, "confidence": number 0..1, "flagged": boolean}. Unreadable, absent, or uncertain fields must be null and flagged true. Preserve struck-out serial rows with struck_out=true; do not silently remove them. The header fields are: ${HEADER_FIELDS.join(', ')}. Include every table row with sl_no, pcs, weight_kg, struck_out, note. Include sampled quality_rows with sl_no, outer_dia_min, outer_dia_max, wall_thickness_min, wall_thickness_max, checks (${CHECK_FIELDS.join(', ')} as true/false/null), sign. Footer fields: ${FOOTER_FIELDS.join(', ')}. Shape: {"header":{field:{value,confidence,flagged}},"rows":[{"sl_no":{...},"pcs":{...},"weight_kg":{...},"struck_out":{...},"note":{...}}],"quality_rows":[{"sl_no":{...},"outer_dia_min":{...},"outer_dia_max":{...},"wall_thickness_min":{...},"wall_thickness_max":{...},"checks":{field:{value,confidence,flagged}},"sign":{...}}],"footer":{field:{value,confidence,flagged}}}.`

function unwrapField(field) {
  if (field && typeof field === 'object' && Object.hasOwn(field, 'value')) {
    const confidence = Math.max(0, Math.min(1, Number(field.confidence) || 0))
    return { value: field.value ?? null, confidence, flagged: Boolean(field.flagged) || field.value == null || confidence < 0.7 }
  }
  return { value: field ?? null, confidence: field == null ? 0 : 0.4, flagged: field == null || true }
}

function normalizeFieldMap(input, keys) {
  return Object.fromEntries(keys.map((key) => [key, unwrapField(input?.[key])]))
}

function parseProductionJson(content) {
  let text = String(content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try { return normalizeProductionExtraction(JSON.parse(text)) } catch (_) { /* provider may wrap the object in prose */ }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try { return normalizeProductionExtraction(JSON.parse(text.slice(start, end + 1))) } catch (_) { /* report as structured failure */ }
  }
  const error = new Error('The vision service returned unreadable JSON. Review the scan and retry extraction; nothing has been saved.')
  error.code = 'FACTORY_BAD_AI_JSON'
  error.status = 502
  throw error
}

function normalizeProductionExtraction(input = {}) {
  return {
    header: normalizeFieldMap(input.header, HEADER_FIELDS),
    rows: (Array.isArray(input.rows) ? input.rows : []).map((row) => normalizeFieldMap(row, ['sl_no','pcs','weight_kg','struck_out','note'])),
    quality_rows: (Array.isArray(input.quality_rows) ? input.quality_rows : []).map((row) => ({
      ...normalizeFieldMap(row, ['sl_no','outer_dia_min','outer_dia_max','wall_thickness_min','wall_thickness_max','sign']),
      checks: normalizeFieldMap(row.checks, CHECK_FIELDS),
    })),
    footer: normalizeFieldMap(input.footer, FOOTER_FIELDS),
  }
}

function valueOf(field) { return field && typeof field === 'object' && Object.hasOwn(field, 'value') ? field.value : field }
function numeric(field) { const raw=valueOf(field); if(raw===null||raw===undefined||raw==='')return null;const value=Number(raw); return Number.isFinite(value) ? value : null }

function computeProductionWarnings(extraction) {
  const warnings = []
  const lowConfidence = []
  const inspect = (group, rows, keys) => {
    for (const [index, row] of (rows || []).entries()) for (const key of keys) {
      const field = row?.[key]
      if (field && (field.flagged || field.value == null || (Number(field.confidence) < 0.7))) lowConfidence.push(`${group}${index ? `[${index + 1}]` : ''}.${key}`)
    }
  }
  inspect('header', [extraction?.header], HEADER_FIELDS)
  inspect('footer', [extraction?.footer], FOOTER_FIELDS)
  inspect('rows', extraction?.rows, ['sl_no','pcs','weight_kg','struck_out'])
  if (lowConfidence.length) warnings.push({ code: 'LOW_CONFIDENCE', message: 'Some extracted cells need careful review.', cells: lowConfidence })
  const rows = extraction?.rows || []
  const pcsSum = rows.reduce((sum, row) => sum + (valueOf(row.struck_out) === true ? 0 : (numeric(row.pcs) || 0)), 0)
  const today = numeric(extraction?.footer?.production_today)
  const previous = numeric(extraction?.footer?.previous_production)
  const total = numeric(extraction?.footer?.total_production)
  if (today != null && pcsSum !== today) warnings.push({ code: 'PCS_TOTAL_MISMATCH', message: `Table pieces (${pcsSum}) do not match Production Today (${today}).` })
  if (previous != null && today != null && total != null && previous + today !== total) warnings.push({ code: 'FOOTER_TOTAL_MISMATCH', message: 'Previous Production + Production Today does not match Total Production.' })
  const perPipe = numeric(extraction?.header?.weight_per_pipe_kg)
  for (const [index, row] of rows.entries()) {
    const pcs = numeric(row.pcs); const weight = numeric(row.weight_kg)
    if (perPipe != null && perPipe > 0 && valueOf(row.struck_out) !== true && pcs > 0 && weight != null && Math.abs(weight - pcs * perPipe) / (pcs * perPipe) > 0.03) warnings.push({ code: 'ROW_WEIGHT_DEVIATION', row: valueOf(row.sl_no) ?? index + 1, message: `Row ${valueOf(row.sl_no) ?? index + 1} weight differs by more than 3% from pieces × weight per pipe.` })
    if (valueOf(row.struck_out) === true) warnings.push({ code: 'STRUCK_OUT_ROW', row: valueOf(row.sl_no) ?? index + 1, message: `Serial ${valueOf(row.sl_no) ?? index + 1} is struck out; it was preserved for review.` })
  }
  for (const serial of [34,35,36]) if (!rows.some((row) => Number(valueOf(row.sl_no)) === serial && (numeric(row.pcs) != null || numeric(row.weight_kg) != null))) warnings.push({ code: 'BLANK_TAIL_ROWS', row: serial, message: `Paper rows ${serial}–36 are blank or not present; confirm the scan.` })
  const endMin = numeric(extraction?.header?.end_thickness_min); const endMax = numeric(extraction?.header?.end_thickness_max)
  for (const quality of extraction?.quality_rows || []) {
    const wallMin = numeric(quality.wall_thickness_min); const wallMax = numeric(quality.wall_thickness_max)
    if ((wallMin != null && ((endMin != null && wallMin < endMin) || (endMax != null && wallMin > endMax))) || (wallMax != null && ((endMin != null && wallMax < endMin) || (endMax != null && wallMax > endMax)))) warnings.push({ code: 'WALL_THICKNESS_RANGE', row: valueOf(quality.sl_no), message: `Sampled wall thickness for row ${valueOf(quality.sl_no) ?? '?'} is outside the header end-thickness range.` })
  }
  for (const [key, label] of [['operator','Operator'],['cutter_man','Cutter Man'],['batch_no','Batch No.']]) if (!valueOf(extraction?.header?.[key])) warnings.push({ code: 'MISSING_HEADER', field: key, message: `${label} is blank or unreadable.` })
  return warnings
}

async function renderUpload(buffer, mimeType) {
  if (mimeType !== 'application/pdf') return [{ pageNumber: 1, buffer, mimeType }]
  const { PDFParse } = require('pdf-parse')
  const parser = new PDFParse({ data: buffer })
  try {
    const meta = await parser.getText()
    const pageCount = meta.total || meta.pages?.length || 0
    if (!pageCount) { const error = new Error('The PDF has no readable pages.'); error.status = 400; throw error }
    if (pageCount > 20) { const error = new Error('This production PDF has more than 20 pages. Split it into smaller files and retry.'); error.status = 413; throw error }
    const screenshots = await parser.getScreenshot({ partial: Array.from({ length: pageCount }, (_, i) => i + 1), scale: 1.5, imageBuffer: true })
    return (screenshots.pages || []).map((page, index) => ({ pageNumber: page.pageNumber || index + 1, buffer: Buffer.from(page.data), mimeType: 'image/png' }))
  } finally { await parser.destroy() }
}

async function extractProductionSheet(buffer, mimeType) {
  const pages = await renderUpload(buffer, mimeType)
  if (!pages.length) { const error = new Error('Could not render the uploaded production sheet.'); error.status = 400; throw error }
  const results = []
  for (const page of pages) {
    const dataUrl = `data:${page.mimeType};base64,${page.buffer.toString('base64')}`
    const messages = [{ role: 'user', content: [{ type: 'text', text: `${PROMPT}\nThis is page ${page.pageNumber} of ${pages.length}. Return the fields and rows visible on this page only.` }, { type: 'image_url', image_url: { url: dataUrl } }] }]
    let response = await nvidiaVisionCompletion({ messages, maxTokens: 4096, timeoutMs: 90000 })
    let parsed
    try { parsed = parseProductionJson(response.content) } catch (error) {
      if (error.code !== 'FACTORY_BAD_AI_JSON') throw error
      response = await nvidiaVisionCompletion({ messages: [{ ...messages[0], content: [{ ...messages[0].content[0], text: `${messages[0].content[0].text}\nReturn a single valid JSON object with no markdown or prose.` }, messages[0].content[1]] }], maxTokens: 4096, timeoutMs: 90000, responseFormat: false })
      parsed = parseProductionJson(response.content)
    }
    results.push({ page_number: page.pageNumber, extraction: parsed, model: response.model })
  }
  const best = (left, right) => Number(right?.confidence || 0) > Number(left?.confidence || 0) ? right : left
  const merged = normalizeProductionExtraction({})
  for (const { extraction } of results) {
    for (const key of HEADER_FIELDS) merged.header[key] = best(merged.header[key], extraction.header[key])
    for (const row of extraction.rows) {
      const serial = valueOf(row.sl_no)
      const existing = merged.rows.find((item) => String(valueOf(item.sl_no)) === String(serial) && serial != null)
      if (existing) for (const key of Object.keys(row)) existing[key] = best(existing[key], row[key])
      else merged.rows.push(row)
    }
    for (const quality of extraction.quality_rows) merged.quality_rows.push(quality)
    for (const key of FOOTER_FIELDS) merged.footer[key] = best(merged.footer[key], extraction.footer[key])
  }
  merged.rows.sort((a,b) => (Number(valueOf(a.sl_no)) || 9999) - (Number(valueOf(b.sl_no)) || 9999))
  return { extraction: merged, warnings: computeProductionWarnings(merged), page_count: pages.length, pages: results.map(({ page_number, model }) => ({ page_number, model })) }
}

function shiftStartForPunch(punchedAt, code) {
  const local = new Date(new Date(punchedAt).toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }))
  const date = new Date(local.getFullYear(), local.getMonth(), local.getDate())
  if (code === 'SECOND' && local.getHours() < 6) date.setDate(date.getDate() - 1)
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`
}

function overlapMinutes(allocation, start, end) {
  const a = Math.max(new Date(allocation.start_at).getTime(), start.getTime())
  const b = Math.min(allocation.end_at ? new Date(allocation.end_at).getTime() : end.getTime(), end.getTime())
  return Math.max(0, Math.floor((b - a) / 60000))
}

module.exports = { HEADER_FIELDS, FOOTER_FIELDS, CHECK_FIELDS, parseProductionJson, normalizeProductionExtraction, computeProductionWarnings, extractProductionSheet, shiftStartForPunch, overlapMinutes, valueOf }
