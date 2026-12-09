'use strict'

const IST = 'Asia/Kolkata'

function localParts(value) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(value))
  return Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]))
}

function dateShiftForPunch(value) {
  const p = localParts(value)
  const hour = Number(p.hour)
  let shiftDate = `${p.year}-${p.month}-${p.day}`
  let shiftCode = hour >= 6 && hour < 18 ? 'FIRST' : 'SECOND'
  if (shiftCode === 'SECOND' && hour < 6) {
    const prior = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) - 1))
    shiftDate = prior.toISOString().slice(0, 10)
  }
  return { shiftDate, shiftCode }
}

function summarizePunches(punches) {
  const sorted = [...punches].sort((a, b) => new Date(a.punched_at) - new Date(b.punched_at))
  const firstIn = sorted.find((p) => p.direction === 'in') || null
  if (!firstIn) return { first_in_at: null, last_out_at: null, worked_minutes: 0, attendance_status: 'absent' }
  const outs = sorted.filter((p) => p.direction === 'out' && new Date(p.punched_at) >= new Date(firstIn.punched_at))
  const lastOut = outs.at(-1) || null
  return {
    first_in_at: firstIn.punched_at,
    last_out_at: lastOut?.punched_at || null,
    worked_minutes: lastOut ? Math.max(0, Math.floor((new Date(lastOut.punched_at) - new Date(firstIn.punched_at)) / 60000)) : null,
    attendance_status: lastOut ? 'complete' : 'missed_punch',
  }
}

function clipInterval(start, end, windowStart, windowEnd) {
  const from = Math.max(new Date(start).getTime(), new Date(windowStart).getTime())
  const to = Math.min(new Date(end).getTime(), new Date(windowEnd).getTime())
  return to > from ? { start_at: new Date(from).toISOString(), end_at: new Date(to).toISOString(), minutes: Math.floor((to - from) / 60000) } : null
}

function currentShift(now = new Date()) {
  const p = localParts(now)
  const hour = Number(p.hour)
  const night = hour >= 18 || hour < 6
  let shiftDate = `${p.year}-${p.month}-${p.day}`
  if (night && hour < 6) {
    const prior = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day) - 1))
    shiftDate = prior.toISOString().slice(0, 10)
  }
  return { shiftCode: night ? 'SECOND' : 'FIRST', shiftDate }
}

function buildMachineTimeRows({ allocations, attendanceByEmployee = {}, operators = [] }) {
  const operatorMap = operators.map((row) => ({ ...row, start: new Date(row.start_at).getTime(), end: new Date(row.end_at || Date.now()).getTime() }))
  return allocations.map((allocation) => {
    const attendanceKey = `${allocation.employee_id}:${allocation.shift_id}:${allocation.shift_date}`
    const attendance = attendanceByEmployee[attendanceKey] || attendanceByEmployee[allocation.employee_id]
    const clipped = attendance?.first_in_at && attendance?.last_out_at
      ? clipInterval(allocation.start_at, allocation.end_at || attendance.last_out_at, attendance.first_in_at, attendance.last_out_at)
      : null
    const rawStart = new Date(allocation.start_at).getTime()
    const rawEnd = new Date(allocation.end_at || Date.now()).getTime()
    const minutes = clipped?.minutes ?? Math.max(0, Math.floor((rawEnd - rawStart) / 60000))
    const teammates = allocation.assigned_role === 'helper' ? operatorMap.filter((op) => op.shift_id === allocation.shift_id && op.shift_date === allocation.shift_date && op.machine_id === (allocation.machine_id || allocation.work_area_id) && op.employee_id !== allocation.employee_id && op.start < rawEnd && op.end > rawStart) : []
    return { ...allocation, minutes, no_attendance: !attendance, clipped_start_at: clipped?.start_at || allocation.start_at, clipped_end_at: clipped?.end_at || allocation.end_at, operators_helped: teammates.map((op) => op.employee_name) }
  })
}

function liveLabel({ firstIn, lastOut, shiftEnd, now = new Date(), cutoffMinutes = 60 }) {
  if (lastOut) return 'checked_out'
  if (!firstIn) return 'not_present'
  const deadline = new Date(new Date(shiftEnd).getTime() + cutoffMinutes * 60000)
  if (new Date(now) > deadline) return 'missed_punch'
  return new Date(now) >= new Date(shiftEnd) ? 'awaiting_punch' : 'working'
}

module.exports = { IST, localParts, dateShiftForPunch, summarizePunches, clipInterval, currentShift, buildMachineTimeRows, liveLabel }
