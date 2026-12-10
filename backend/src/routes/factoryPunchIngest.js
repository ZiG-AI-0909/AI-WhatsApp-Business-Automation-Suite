'use strict'

// Machine-to-machine attendance ingestion for the future HR integration.
// This router is mounted BEFORE the portal auth middleware and authenticates
// every request with a per-source API key. Punches are append-only and
// idempotent: replaying the same payload never creates duplicates.
const express = require('express')
const crypto = require('crypto')
const { supabase } = require('../database/supabaseClient')
const { parsePunchInstant, idempotencyKey } = require('../factory/factoryAttendance')

const router = express.Router()
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')

router.post('/punch', async (req, res) => {
  try {
    const apiKey = String(req.get('x-factory-punch-key') || '').trim()
    if (!/^[a-f0-9]{64}$/i.test(apiKey)) return res.status(401).json({ error: 'A valid x-factory-punch-key header is required.' })
    const sourceResult = await supabase.from('factory_punch_sources')
      .select('id,name,department_id,created_by,active').eq('key_hash', sha256(apiKey.toLowerCase())).maybeSingle()
    if (sourceResult.error) throw sourceResult.error
    const source = sourceResult.data
    if (!source || !source.active) return res.status(401).json({ error: 'This punch source is unknown or inactive.' })

    const input = Array.isArray(req.body?.records) ? req.body.records : Array.isArray(req.body) ? req.body : req.body ? [req.body] : []
    if (!input.length) return res.status(400).json({ error: 'Send one punch or a records array.' })
    if (input.length > 1000) return res.status(400).json({ error: 'Send at most 1000 punches per request.' })

    const ids = [...new Set(input.map((row) => String(row.employee_id || '').trim()).filter(Boolean))]
    const codes = [...new Set(input.map((row) => String(row.employee_code || '').trim().toUpperCase()).filter(Boolean))]
    if (!ids.length && !codes.length) return res.status(400).json({ error: 'Every punch needs employee_id or employee_code.' })
    let employeeQuery = supabase.from('factory_employees').select('id,employee_code,department_id,active').eq('active', true)
    if (source.department_id) employeeQuery = employeeQuery.eq('department_id', source.department_id)
    const employeeResult = await employeeQuery
    if (employeeResult.error) throw employeeResult.error
    const employees = employeeResult.data || []
    const byId = new Map(employees.map((row) => [row.id, row]))
    const byCode = new Map(employees.map((row) => [String(row.employee_code).toUpperCase(), row]))

    const errors = []
    const prepared = input.map((row, index) => {
      const employee = row.employee_id ? byId.get(String(row.employee_id)) : byCode.get(String(row.employee_code || '').trim().toUpperCase())
      const instant = parsePunchInstant(row.punched_at)
      const direction = String(row.direction || '').trim().toLowerCase()
      if (!employee) errors.push({ index, error: source.department_id ? 'Employee is not active in this source department.' : 'Unknown or inactive employee.' })
      if (!instant) errors.push({ index, error: 'punched_at must be ISO with timezone or YYYY-MM-DD HH:mm[:ss] IST.' })
      if (!['in', 'out'].includes(direction)) errors.push({ index, error: 'direction must be in or out.' })
      if (!employee || !instant || !['in', 'out'].includes(direction)) return null
      return {
        employee_id: employee.id,
        punched_at: instant.toISOString(),
        direction,
        source_event_id: row.source_event_id == null ? null : String(row.source_event_id).slice(0, 200),
        raw: { source: source.name, payload: row.raw || undefined, received_at: new Date().toISOString() },
      }
    })
    if (errors.length) return res.status(400).json({ error: 'One or more punches are invalid. Nothing was imported.', details: errors })

    const records = prepared.map((row) => ({
      ...row,
      event_key: idempotencyKey({ source: `hr:${source.name}`, source_event_id: row.source_event_id, employee_id: row.employee_id, normalized_punched_at: row.punched_at, direction: row.direction }),
    }))
    const importKey = sha256(records.map((row) => row.event_key).sort().join('|'))
    const result = await supabase.rpc('factory_import_attendance', {
      p_actor_id: source.created_by,
      p_import_key: importKey,
      p_source: `hr:${source.name}`.slice(0, 80),
      p_records: records,
    })
    if (result.error) throw result.error
    await supabase.from('factory_punch_sources').update({ last_used_at: new Date().toISOString() }).eq('id', source.id)

    const latestOut = new Map()
    for (const record of records) if (record.direction === 'out') latestOut.set(record.employee_id, record.punched_at)
    for (const [employeeId, outAt] of latestOut) {
      await supabase.rpc('factory_close_allocations', { p_employee_id: employeeId, p_at: outAt, p_actor_id: source.created_by, p_reason: `HR punch source: ${source.name}` })
    }

    const payload = result.data || {}
    return res.status(payload.already_imported ? 200 : 201).json({
      success: true,
      source: source.name,
      received: records.length,
      imported_count: payload.imported_count ?? 0,
      skipped_count: payload.skipped_count ?? 0,
      already_imported: Boolean(payload.already_imported),
      import_id: payload.import_id || null,
    })
  } catch (error) {
    console.error('[factory punch ingest]', error.message)
    return res.status(500).json({ error: 'Could not import attendance punches.' })
  }
})

module.exports = router
