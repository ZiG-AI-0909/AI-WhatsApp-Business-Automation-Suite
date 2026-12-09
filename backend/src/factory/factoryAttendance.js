'use strict'

const { parse } = require('csv-parse/sync')
const crypto = require('crypto')

// Vendor-neutral adapter contract: normalize a source row to {employee_code, punched_at, direction, source_event_id, raw}.
function genericCsvAdapter(row) {
  const get = (...keys) => {
    const key = Object.keys(row).find((candidate) => keys.includes(candidate.trim().toLowerCase().replace(/[\s-]+/g, '_')))
    return key ? row[key] : ''
  }
  const directionRaw = String(get('direction', 'in_out', 'punch_type')).trim().toLowerCase()
  const direction = /^(in|check_in|checkin|entry)$/.test(directionRaw) ? 'in' : /^(out|check_out|checkout|exit)$/.test(directionRaw) ? 'out' : null
  return { employee_code: String(get('employee_code', 'employee_id', 'emp_code')).trim(), punched_at: String(get('punched_at', 'timestamp', 'datetime', 'date_time')).trim(), direction, source_event_id: String(get('source_event_id', 'event_id', 'punch_id')).trim() || null, raw: row }
}

function parseAttendanceCsv(buffer, adapter = genericCsvAdapter) {
  const rows = parse(buffer, { bom: true, columns: true, skip_empty_lines: true, trim: true, relax_column_count: false })
  return rows.map((row, index) => ({ ...adapter(row), row_number: index + 2 }))
}

function parsePunchInstant(value) {
  const text = String(value || '').trim()
  if (!text) return null
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)
  const instant = hasZone ? new Date(text) : (() => {
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/)
    if (!match) return new Date(NaN)
    const [, year, month, day, hour, minute, second = '0'] = match
    return new Date(`${year}-${month}-${day}T${String(hour).padStart(2, '0')}:${minute}:${String(second).padStart(2, '0')}+05:30`)
  })()
  return Number.isFinite(instant.getTime()) ? instant : null
}

function validatePunches(rows, employeeByCode) {
  return rows.map((row) => {
    const employee = employeeByCode.get(String(row.employee_code || '').toUpperCase())
    const instant = parsePunchInstant(row.punched_at)
    const errors = []
    if (!employee) errors.push('Unknown employee code')
    if (!instant) errors.push('Use YYYY-MM-DD HH:mm[:ss] IST or an ISO timestamp with timezone')
    if (!['in', 'out'].includes(row.direction)) errors.push('Direction must be in or out')
    return { ...row, employee_id: employee?.id || null, employee_name: employee?.full_name || null, normalized_punched_at: instant ? instant.toISOString() : null, errors }
  })
}

function idempotencyKey(punch) {
  const identity = [punch.source || 'csv', punch.source_event_id || '', punch.employee_id, punch.normalized_punched_at, punch.direction].join('|')
  return crypto.createHash('sha256').update(identity).digest('hex')
}

module.exports = { genericCsvAdapter, parseAttendanceCsv, parsePunchInstant, validatePunches, idempotencyKey }
