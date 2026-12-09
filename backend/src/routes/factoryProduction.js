'use strict'

const express = require('express')
const multer = require('multer')
const crypto = require('crypto')
const ExcelJS = require('exceljs')
const { supabase } = require('../database/supabaseClient')
const { requireFactoryAccess } = require('../factory/factoryAccess')
const { scopeDepartments } = require('./factoryRouteUtils')
const { checkDb } = require('../factory/factoryService')
const { extractProductionSheet, computeProductionWarnings, valueOf } = require('../factory/factoryProduction')

const router = express.Router()
const BUCKET = 'factory-production-sheets'
const SIGNED_SECONDS = 300
const storage = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } })
const view = requireFactoryAccess({ roles: ['admin','supervisor','production_staff','hr_attendance','viewer'] })
const editor = requireFactoryAccess({ roles: ['admin','supervisor','production_staff'] })
const supervisor = requireFactoryAccess({ roles: ['admin','supervisor'] })
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function fail(res, error) {
  console.error('[factory production]', error.message)
  const status = error.status || (error.code === '23505' ? 409 : 500)
  const message = error.code === '23505' ? 'A production sheet with this file or machine, shift and date already exists.' : (status === 500 ? 'Could not complete the production sheet request.' : error.message)
  return res.status(status).json({ error: message, code: error.code || 'FACTORY_PRODUCTION_FAILED' })
}
function db(result, message) { if (result?.error) { const e = new Error(result.error.message || message); e.code = result.error.code; throw e } return result?.data }
function sha256(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex') }
function validFile(file) {
  if (!file) { const e = new Error('Upload a JPG, PNG or PDF production sheet.'); e.status = 400; throw e }
  const b = file.buffer
  const valid = (file.mimetype === 'image/jpeg' && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ||
    (file.mimetype === 'image/png' && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) ||
    (file.mimetype === 'application/pdf' && b.subarray(0,5).toString() === '%PDF-')
  if (!valid) { const e = new Error('The file contents do not match a supported JPG, PNG or PDF file.'); e.status = 400; throw e }
}
async function ensurePrivateBucket() {
  const { data, error } = await supabase.storage.listBuckets()
  if (error) throw error
  const found = (data || []).find((bucket) => bucket.name === BUCKET)
  if (!found) {
    const created = await supabase.storage.createBucket(BUCKET, { public: false, fileSizeLimit: 15 * 1024 * 1024, allowedMimeTypes: ['image/jpeg','image/png','application/pdf'] })
    if (created.error) throw created.error
  } else if (found.public) {
    const updated = await supabase.storage.updateBucket(BUCKET, { public: false, fileSizeLimit: 15 * 1024 * 1024, allowedMimeTypes: ['image/jpeg','image/png','application/pdf'] })
    if (updated.error) throw new Error(`The existing ${BUCKET} bucket is public and could not be made private: ${updated.error.message}`)
  }
}
function assertDepartment(req, departmentId) {
  if (req.factory.isAdmin || req.factory.departmentIds.includes(departmentId)) return
  const e = new Error('Your factory department access does not include this production sheet.')
  e.status = 403
  throw e
}
function cellField(field) { return valueOf(field) }
function fieldNumber(field) { const value = Number(cellField(field)); return Number.isFinite(value) ? value : null }
function mapRows(extraction) {
  return (extraction.rows || []).map((row) => ({ sl_no: fieldNumber(row.sl_no), pcs: fieldNumber(row.pcs), weight_kg: fieldNumber(row.weight_kg), struck_out: cellField(row.struck_out) === true, note: cellField(row.note) || null }))
}

router.post('/extract', editor, storage.single('file'), async (req, res) => {
  try {
    validFile(req.file)
    const fileHash = sha256(req.file.buffer)
    const existing = db(await supabase.from('factory_production_sheets').select('id,status').eq('file_hash',fileHash).maybeSingle(),'Could not check duplicate file')
    if (existing) return res.status(409).json({ error: `This exact file is already saved as a ${existing.status} production sheet.`, code: 'FACTORY_DUPLICATE_FILE' })
    const result = await extractProductionSheet(req.file.buffer, req.file.mimetype)
    return res.json({ ...result, file_hash: fileHash, original_file_name: req.file.originalname })
  } catch (error) { return fail(res, error) }
})

router.post('/drafts', editor, storage.single('file'), async (req, res) => {
  let objectPath = null
  try {
    validFile(req.file)
    const fileHash = sha256(req.file.buffer)
    let review; let extraction
    try { review = JSON.parse(req.body?.review || '{}'); extraction = JSON.parse(req.body?.extraction || '{}') } catch (_) { return res.status(400).json({ error: 'Production review data is invalid. Re-extract and review the sheet.' }) }
    if (review.file_hash !== fileHash) return res.status(409).json({ error: 'The uploaded file changed after extraction. Please extract and review it again.' })
    if (!uuid.test(review.machine_id || '') || !uuid.test(review.shift_id || '') || !/^\d{4}-\d{2}-\d{2}$/.test(review.shift_date || '')) return res.status(400).json({ error: 'Choose a machine, configured shift and shift start date.' })
    if (!Array.isArray(extraction.rows) || !extraction.header || !extraction.footer) return res.status(400).json({ error: 'Review must include the extracted header, rows and footer.' })
    const machine = db(await supabase.from('factory_machines').select('id,department_id,kind,active').eq('id',review.machine_id).maybeSingle(),'Could not load production machine')
    if (!machine || machine.kind !== 'machine' || !machine.active) return res.status(400).json({ error: 'Choose an active production machine.' })
    assertDepartment(req, machine.department_id)
    const hashExisting = db(await supabase.from('factory_production_sheets').select('id').eq('file_hash',fileHash).maybeSingle(),'Could not check duplicate file')
    if (hashExisting) return res.status(409).json({ error: 'This exact file is already saved as a production sheet.', code: 'FACTORY_DUPLICATE_FILE' })
    const slotExisting = db(await supabase.from('factory_production_sheets').select('id,status').eq('machine_id',machine.id).eq('shift_id',review.shift_id).eq('shift_date',review.shift_date).neq('status','void').maybeSingle(),'Could not check duplicate shift sheet')
    if (slotExisting) return res.status(409).json({ error: `A ${slotExisting.status} sheet already exists for this machine, shift and date.`, code: 'FACTORY_DUPLICATE_SHIFT' })
    await ensurePrivateBucket()
    const extension = req.file.mimetype === 'application/pdf' ? 'pdf' : req.file.mimetype === 'image/png' ? 'png' : 'jpg'
    objectPath = `${machine.department_id}/${review.shift_date}/${crypto.randomUUID()}.${extension}`
    const uploaded = await supabase.storage.from(BUCKET).upload(objectPath,req.file.buffer,{ contentType:req.file.mimetype, upsert:false })
    if (uploaded.error) throw uploaded.error
    const signed = await supabase.storage.from(BUCKET).createSignedUrl(objectPath,SIGNED_SECONDS)
    if (signed.error) throw signed.error
    const warnings = computeProductionWarnings(extraction)
    const payload = { machine_id:machine.id, shift_id:review.shift_id, shift_date:review.shift_date, file_hash:fileHash, file_path:objectPath,
      original_file_name:String(req.file.originalname || 'production-sheet').slice(0,240), mime_type:req.file.mimetype, extraction, warnings }
    const result = await supabase.rpc('factory_save_production_draft',{p_actor_id:req.factory.userId,p_data:payload})
    if (result.error) { const e = new Error(result.error.message); e.code=result.error.code; throw e }
    return res.status(201).json({ sheet:result.data, signed_url:signed.data.signedUrl, warnings })
  } catch (error) {
    if (objectPath) await supabase.storage.from(BUCKET).remove([objectPath]).catch(() => {})
    return fail(res,error)
  }
})

router.get('/sheets', view, async (req,res) => {
  try {
    const departments = scopeDepartments(req,req.query.department_id)
    let query = supabase.from('factory_production_sheets').select('id,department_id,machine_id,shift_id,shift_date,status,original_file_name,head,pipe_size,od,operator_name,batch_no,previous_production,production_today,total_production,warnings,created_at,confirmed_at,voided_at,void_reason').order('shift_date',{ascending:false}).order('created_at',{ascending:false}).limit(300)
    if (Array.isArray(departments)) { if (!departments.length) return res.json({data:[]}); query=query.in('department_id',departments) }
    if (req.query.status && ['draft','confirmed','void'].includes(req.query.status)) query=query.eq('status',req.query.status)
    const rows=db(await query,'Could not load production sheets') || []
    const ids=[...new Set(rows.flatMap((r)=>[r.machine_id,r.shift_id,r.department_id]))]
    const [machines,shifts,depts]=await Promise.all([
      supabase.from('factory_machines').select('id,machine_no,name').in('id',rows.map((r)=>r.machine_id)),
      supabase.from('factory_shifts').select('id,name,code').in('id',rows.map((r)=>r.shift_id)),
      supabase.from('factory_departments').select('id,name').in('id',rows.map((r)=>r.department_id)),
    ])
    for(const result of [machines,shifts,depts]) if(result.error) throw result.error
    const machineMap=new Map(machines.data.map((r)=>[r.id,r]));const shiftMap=new Map(shifts.data.map((r)=>[r.id,r]));const deptMap=new Map(depts.data.map((r)=>[r.id,r]))
    return res.json({data:rows.map((r)=>({...r,machine:machineMap.get(r.machine_id),shift:shiftMap.get(r.shift_id),department:deptMap.get(r.department_id)}))})
  } catch(error){return fail(res,error)}
})

router.get('/sheets/:id/file',view,async(req,res)=>{
  try {
    if(!uuid.test(req.params.id))return res.status(400).json({error:'Invalid sheet id.'})
    const sheet=db(await supabase.from('factory_production_sheets').select('id,department_id,file_path').eq('id',req.params.id).maybeSingle(),'Could not load production sheet')
    if(!sheet)return res.status(404).json({error:'Production sheet not found.'})
    assertDepartment(req,sheet.department_id)
    const signed=await supabase.storage.from(BUCKET).createSignedUrl(sheet.file_path,SIGNED_SECONDS)
    if(signed.error)throw signed.error
    return res.json({url:signed.data.signedUrl,expires_in:SIGNED_SECONDS})
  }catch(error){return fail(res,error)}
})

router.post('/sheets/:id/confirm',editor,async(req,res)=>{
  try{if(!uuid.test(req.params.id))return res.status(400).json({error:'Invalid sheet id.'});const result=await supabase.rpc('factory_confirm_production_sheet',{p_actor_id:req.factory.userId,p_sheet_id:req.params.id});if(result.error)throw Object.assign(new Error(result.error.message),{code:result.error.code});return res.json({sheet:result.data})}catch(error){return fail(res,error)}
})
router.post('/sheets/:id/void',supervisor,async(req,res)=>{
  try{if(!uuid.test(req.params.id))return res.status(400).json({error:'Invalid sheet id.'});const reason=String(req.body?.reason||'').trim();if(!reason)return res.status(400).json({error:'Enter a reason to void this production sheet.'});const result=await supabase.rpc('factory_void_production_sheet',{p_actor_id:req.factory.userId,p_sheet_id:req.params.id,p_reason:reason});if(result.error)throw Object.assign(new Error(result.error.message),{code:result.error.code});return res.json({sheet:result.data})}catch(error){return fail(res,error)}
})

async function getSummary(req) {
  const from=req.query.from; const to=req.query.to
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from||'')||!/^\d{4}-\d{2}-\d{2}$/.test(to||'')||from>to){const e=new Error('Choose a valid report date range.');e.status=400;throw e}
  const departments=scopeDepartments(req,req.query.department_id)
  let query=supabase.from('factory_production_sheets').select('*').eq('status','confirmed').gte('shift_date',from).lte('shift_date',to).order('shift_date')
  if(Array.isArray(departments)){if(!departments.length)return [];query=query.in('department_id',departments)}
  if(req.query.machine_id)query=query.eq('machine_id',req.query.machine_id)
  if(req.query.shift_id)query=query.eq('shift_id',req.query.shift_id)
  const sheets=db(await query,'Could not load confirmed production sheets')||[]
  const ids=sheets.map(s=>s.id)
  const [rowsResult,qualityResult,machinesResult,deptsResult,shiftsResult]=await Promise.all([
    ids.length?supabase.from('factory_production_sheet_rows').select('*').in('sheet_id',ids):Promise.resolve({data:[],error:null}),
    ids.length?supabase.from('factory_production_quality_checks').select('*').in('sheet_id',ids):Promise.resolve({data:[],error:null}),
    supabase.from('factory_machines').select('id,machine_no,name').in('id',[...new Set(sheets.map(s=>s.machine_id))]),
    supabase.from('factory_departments').select('id,name').in('id',[...new Set(sheets.map(s=>s.department_id))]),
    supabase.from('factory_shifts').select('id,name,code,start_time,end_time,crosses_midnight').in('id',[...new Set(sheets.map(s=>s.shift_id))]),
  ])
  for(const r of [rowsResult,qualityResult,machinesResult,deptsResult,shiftsResult])if(r.error)throw r.error
  const rows=rowsResult.data||[];const quality=qualityResult.data||[];const machineMap=new Map((machinesResult.data||[]).map(x=>[x.id,x]));const deptMap=new Map((deptsResult.data||[]).map(x=>[x.id,x.name]));const shiftMap=new Map((shiftsResult.data||[]).map(x=>[x.id,x]))
  const crewMap=new Map()
  const crewRows=ids.length?db(await supabase.from('factory_production_sheet_crew').select('*').in('sheet_id',ids),'Could not load saved sheet crew')||[]:[]
  const employeeIds=[...new Set(crewRows.map(row=>row.employee_id))]
  const employees=employeeIds.length?db(await supabase.from('factory_employees').select('id,full_name,employee_code,primary_role').in('id',employeeIds),'Could not load crew names')||[]:[]
  const employeeMap=new Map(employees.map(employee=>[employee.id,employee]))
  for(const crew of crewRows){if(!crewMap.has(crew.sheet_id))crewMap.set(crew.sheet_id,[]);crewMap.get(crew.sheet_id).push({...crew,minutes:crew.overlap_minutes,employee:employeeMap.get(crew.employee_id)})}
  const rowsBySheet=new Map();for(const row of rows){if(!rowsBySheet.has(row.sheet_id))rowsBySheet.set(row.sheet_id,[]);rowsBySheet.get(row.sheet_id).push(row)}
  return sheets.map(sheet=>({ ...sheet,machine:machineMap.get(sheet.machine_id),department_name:deptMap.get(sheet.department_id)||'',shift:shiftMap.get(sheet.shift_id),rows:rowsBySheet.get(sheet.id)||[],quality:quality.filter(q=>q.sheet_id===sheet.id),crew:crewMap.get(sheet.id)||[],crew_hours:Number(((crewMap.get(sheet.id)||[]).reduce((n,c)=>n+c.minutes,0)/60).toFixed(2)),rejection_note:'Rejection not recorded on this sheet' }))
}

function buildSummary(sheets) {
  const groups=new Map()
  for(const sheet of sheets){const month=sheet.shift_date.slice(0,7);for(const [dimension,key] of [['machine',sheet.machine?.machine_no||sheet.machine?.name],['day',sheet.shift_date],['month',month],['department',sheet.department_name],['pipe_size',sheet.od||sheet.pipe_size||'Not recorded']]){const groupKey=`${dimension}:${key}`;let g=groups.get(groupKey);if(!g){g={dimension,key,pieces:0,total_weight_kg:0,sheets:0,crew_hours:0};groups.set(groupKey,g)}g.sheets++;g.crew_hours+=sheet.crew_hours;for(const row of sheet.rows){if(!row.struck_out){g.pieces+=Number(row.pcs||0);g.total_weight_kg+=Number(row.weight_kg||0)}}}}
  return [...groups.values()].map(g=>({...g,total_weight_kg:Number(g.total_weight_kg.toFixed(3)),crew_hours:Number(g.crew_hours.toFixed(2))}))
}

router.get('/reports/summary',view,async(req,res)=>{try{const sheets=await getSummary(req);return res.json({data:buildSummary(sheets),sheets:sheets.map(s=>({id:s.id,date:s.shift_date,machine:s.machine?.machine_no||s.machine?.name,department:s.department_name,shift:s.shift?.name,crew:s.crew.map(c=>({name:c.employee?.full_name,role:c.assigned_role,minutes:c.minutes})),crew_hours:s.crew_hours,rejection_note:s.rejection_note}))})}catch(error){return fail(res,error)}})

function paperWorkbook(sheetData) {
  const workbook=new ExcelJS.Workbook();workbook.creator='Sudarshan Factory ERP';
  const sheet=workbook.addWorksheet('Production sheet',{pageSetup:{orientation:'landscape',fitToPage:true,fitToWidth:1}})
  sheet.mergeCells('A1:Q1');sheet.getCell('A1').value='Sudarshan Extrusions Pvt Ltd, Bangalore - PRODUCTION SHEET';sheet.getCell('A1').font={bold:true,size:16}
  sheet.mergeCells('A2:Q2');sheet.getCell('A2').value='Form SEPL/PROD-01/F/04';
  const s=sheetData;const headers=[['Date',s.production_date_written||s.shift_date],['Head',s.head],['Die',s.die],['M/C No.',s.machine?.machine_no||s.machine_no_written],['Shift',s.shift?.code],['Cone',s.cone],['Mandrel',s.mandrel],['O.D.',s.od],['I.D.',s.id_value],['Size',s.pipe_size],['Length of pipe',s.pipe_length],['Weight (kg per pipe)',s.weight_per_pipe_kg],['Operator',s.operator_name],['Cutter Man',s.cutter_man],['Batch No.',s.batch_no]]
  let row=4;for(let i=0;i<headers.length;i+=3){const part=headers.slice(i,i+3);for(let j=0;j<part.length;j++){const col=j*4+1;sheet.getCell(row,col).value=part[j][0];sheet.getCell(row,col+1).value=part[j][1]??''}row++}
  row+=1;const startRows=row;sheet.addRow(['Sl. No.','Pcs','Weight (kg)','Struck out / note']);row++
  for(const item of s.rows){sheet.addRow([item.sl_no,item.pcs,item.weight_kg,item.struck_out?'STRUCK OUT':'' ]);row++}
  const tableLast=row-1;sheet.addRow(['Total',`=SUMIF(D${startRows+1}:D${tableLast},"<>STRUCK OUT",B${startRows+1}:B${tableLast})`,`=SUMIF(D${startRows+1}:D${tableLast},"<>STRUCK OUT",C${startRows+1}:C${tableLast})`]);row+=2
  sheet.addRow(['Sl. No.','O.D. min','O.D. max','Wall min','Wall max','Pinhole','Spider line','Deep line','Wavines','Vacuum bubbles','Crack/Depression','Black spot/Dust','Sign'])
  for(const q of s.quality)sheet.addRow([q.sl_no,q.outer_dia_min,q.outer_dia_max,q.wall_thickness_min,q.wall_thickness_max,q.pinhole,q.spider_line,q.deep_line,q.wavines,q.vacuum_bubbles,q.crack_depression,q.black_spot_dust,q.sign])
  row=sheet.rowCount+2;sheet.addRow(['Previous Production',s.previous_production]);sheet.addRow(['Production Today',s.production_today]);sheet.addRow(['Total Production',`=B${row}+B${row+1}`]);sheet.addRow(['Rejection','Rejection not recorded on this sheet']);
  sheet.columns=[{width:18},{width:15},{width:16},{width:20},{width:15},{width:15},{width:16},{width:16},{width:16},{width:18},{width:20},{width:18},{width:18},{width:14},{width:14},{width:14},{width:14}]
  sheet.getRow(startRows).font={bold:true};sheet.eachRow((r,n)=>{if(n>2)r.alignment={vertical:'middle',wrapText:true}})
  return workbook
}

router.get('/sheets/:id/export.xlsx',view,async(req,res)=>{
  try {
    if(!uuid.test(req.params.id))return res.status(400).json({error:'Invalid sheet id.'})
    const sheet=db(await supabase.from('factory_production_sheets').select('*').eq('id',req.params.id).maybeSingle(),'Could not load sheet')
    if(!sheet)return res.status(404).json({error:'Sheet not found.'})
    assertDepartment(req,sheet.department_id)
    const [rows,quality,machine,shift,crew]=await Promise.all([
      supabase.from('factory_production_sheet_rows').select('*').eq('sheet_id',sheet.id).order('sl_no'),
      supabase.from('factory_production_quality_checks').select('*').eq('sheet_id',sheet.id).order('sl_no'),
      supabase.from('factory_machines').select('id,machine_no,name').eq('id',sheet.machine_id).single(),
      supabase.from('factory_shifts').select('id,name,code').eq('id',sheet.shift_id).single(),
      supabase.from('factory_production_sheet_crew').select('*').eq('sheet_id',sheet.id).order('overlap_start_at'),
    ])
    for(const r of [rows,quality,machine,shift,crew])if(r.error)throw r.error
    const workbook=paperWorkbook({...sheet,rows:rows.data,quality:quality.data,machine:machine.data,shift:shift.data})
    const crewSheet=workbook.addWorksheet('Machine crew (IST)')
    crewSheet.columns=[{header:'Employee',key:'employee',width:28},{header:'Employee ID',key:'employee_code',width:18},{header:'Role',key:'role',width:15},{header:'Machine',key:'machine',width:18},{header:'Shift date',key:'shift_date',width:15},{header:'Start (IST)',key:'start',width:26},{header:'End (IST)',key:'end',width:26},{header:'Overlap minutes',key:'minutes',width:18},{header:'Overlap hours',key:'hours',width:16}]
    const employeeIds=[...new Set((crew.data||[]).map(c=>c.employee_id))]
    const employees=employeeIds.length?db(await supabase.from('factory_employees').select('id,full_name,employee_code').in('id',employeeIds),'Could not load crew names')||[]:[]
    const people=new Map(employees.map(e=>[e.id,e]))
    const formatIST=(instant)=>new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short',hour12:true}).format(new Date(instant))
    for(const member of crew.data||[]){const person=people.get(member.employee_id)||{};crewSheet.addRow({employee:person.full_name||'Unknown',employee_code:person.employee_code||'',role:member.assigned_role,machine:machine.data.machine_no,shift_date:sheet.shift_date,start:formatIST(member.overlap_start_at),end:formatIST(member.overlap_end_at),minutes:member.overlap_minutes,hours:Number((member.overlap_minutes/60).toFixed(2))})}
    crewSheet.getRow(1).font={bold:true}
    res.set('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.set('Content-Disposition',`attachment; filename="production-sheet-${sheet.shift_date}.xlsx"`)
    await workbook.xlsx.write(res);res.end()
  }catch(error){return fail(res,error)}
})

router.get('/reports/summary.xlsx',view,async(req,res)=>{try{const sheets=await getSummary(req);const workbook=new ExcelJS.Workbook();workbook.creator='Sudarshan Factory ERP';const summary=workbook.addWorksheet('Production summary');summary.columns=[{header:'Dimension',key:'dimension',width:18},{header:'Group',key:'key',width:24},{header:'Pieces',key:'pieces',width:14},{header:'Total weight kg',key:'total_weight_kg',width:18},{header:'Sheets',key:'sheets',width:12},{header:'Crew hours',key:'crew_hours',width:14}];for(const row of buildSummary(sheets))summary.addRow(row);summary.getRow(1).font={bold:true};const detail=workbook.addWorksheet('Confirmed sheets');detail.columns=[{header:'Shift date (IST)',key:'date',width:16},{header:'Department',key:'department',width:22},{header:'Machine',key:'machine',width:16},{header:'Shift',key:'shift',width:20},{header:'O.D. / size',key:'od',width:18},{header:'Pieces',key:'pieces',width:14},{header:'Total weight kg',key:'weight',width:18},{header:'Sheets',key:'sheets',width:10},{header:'Crew hours',key:'crew',width:14},{header:'Crew',key:'crew_names',width:70},{header:'Quality note',key:'note',width:36}];const fmt=(v)=>new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short',hour12:true}).format(new Date(v));for(const sheet of sheets){detail.addRow({date:sheet.shift_date,department:sheet.department_name,machine:sheet.machine?.machine_no,shift:sheet.shift?.name,od:sheet.od||sheet.pipe_size,pieces:sheet.rows.filter(r=>!r.struck_out).reduce((n,r)=>n+Number(r.pcs||0),0),weight:sheet.rows.filter(r=>!r.struck_out).reduce((n,r)=>n+Number(r.weight_kg||0),0),sheets:1,crew:sheet.crew_hours,crew_names:sheet.crew.map(c=>`${c.employee?.full_name||'Unknown'} (${c.assigned_role}, ${c.minutes} min, ${fmt(c.overlap_start_at)}–${fmt(c.overlap_end_at)} IST)`).join(', '),note:sheet.rejection_note})}detail.getRow(1).font={bold:true};res.set('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');res.set('Content-Disposition',`attachment; filename="factory-production-${req.query.from}-${req.query.to}.xlsx"`);await workbook.xlsx.write(res);res.end()}catch(error){return fail(res,error)}})

module.exports=router
