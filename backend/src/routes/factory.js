const express = require('express')
const multer = require('multer')
const { supabase } = require('../database/supabaseClient')
const { requireFactoryAccess, factoryPrincipal } = require('../factory/factoryAccess')
const { buildWorkbookPreview, commitWorkbook, roleMappingObject, updateRoleMapping, checkDb, makeCommitPayload } = require('../factory/factoryService')
const { normalizeName, departmentCode } = require('../factory/factoryWorkbookParser')

const router = express.Router()
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } })
const activeRole = requireFactoryAccess()
const adminOnly = requireFactoryAccess({ adminOnly: true })
const allowedMasterRoles = ['admin','supervisor','production_staff','hr_attendance','viewer']
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function sendError(res, error) {
  console.error('[factory] request failed:', error.message)
  return res.status(error.status || 500).json({ error: error.status ? error.message : 'Factory request failed. Please try again.', code: error.code || 'FACTORY_REQUEST_FAILED' })
}

function pageValues(req) {
  const page = Math.max(1, Math.min(100000, Number.parseInt(req.query.page, 10) || 1))
  const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 50))
  return { page, limit, start: (page - 1) * limit }
}

function scopeDepartments(req, requested) {
  if (req.factory.isAdmin) return requested ? [requested] : null
  if (!req.factory.departmentIds.length) return []
  if (requested && !req.factory.departmentIds.includes(requested)) return []
  return requested ? [requested] : req.factory.departmentIds
}

router.get('/access', async (req, res) => {
  try {
    const principal = await factoryPrincipal(req)
    return res.json({ enabled: true, can_access: principal.roles.length > 0, super_admin:principal.isSuperAdmin, role: principal.role, roles: principal.roles, department_ids: principal.departmentIds })
  } catch (error) { return sendError(res, error) }
})

router.get('/departments', activeRole, async (req, res) => {
  try {
    let query = supabase.from('factory_departments').select('id,code,name,sort_order,active,created_at,updated_at').order('sort_order').order('name')
    if (!req.factory.isAdmin) {
      if (!req.factory.departmentIds.length) return res.json({ data: [], count: 0 })
      query = query.in('id', req.factory.departmentIds).eq('active',true)
    }
    const data = checkDb(await query, 'Could not load factory departments') || []
    return res.json({ data, count: data.length })
  } catch (error) { return sendError(res, error) }
})

router.post('/departments',adminOnly,async(req,res)=>{
  try{
    const name=String(req.body?.name||'').trim().replace(/\s+/g,' ')
    if(!name||name.length>120)return res.status(400).json({error:'Enter a department name up to 120 characters.'})
    const code=departmentCode(name)
    const row=checkDb(await supabase.from('factory_departments').insert({code,name,sort_order:Number(req.body?.sort_order)||0,created_by:req.factory.userId,updated_by:req.factory.userId}).select().single(),'Could not create department')
    return res.status(201).json({department:row})
  }catch(error){return sendError(res,error)}
})

router.patch('/departments/:id',adminOnly,async(req,res)=>{
  try{
    if(!uuid.test(req.params.id))return res.status(400).json({error:'Invalid department identifier.'})
    const update={updated_at:new Date().toISOString(),updated_by:req.factory.userId}
    if(Object.hasOwn(req.body||{},'name')){
      const name=String(req.body.name||'').trim().replace(/\s+/g,' ')
      if(!name||name.length>120)return res.status(400).json({error:'Enter a department name up to 120 characters.'})
      update.name=name;update.code=departmentCode(name)
    }
    if(Object.hasOwn(req.body||{},'active'))update.active=Boolean(req.body.active)
    if(Object.hasOwn(req.body||{},'sort_order'))update.sort_order=Number(req.body.sort_order)||0
    const row=checkDb(await supabase.from('factory_departments').update(update).eq('id',req.params.id).select().single(),'Could not update department')
    return res.json({department:row})
  }catch(error){return sendError(res,error)}
})

router.get('/employees', activeRole, async (req, res) => {
  try {
    const { page, limit, start } = pageValues(req)
    const scopes = scopeDepartments(req, req.query.department_id)
    if (Array.isArray(scopes) && !scopes.length) return res.json({ data: [], count: 0, page, limit })
    let query = supabase.from('factory_employees').select('id,employee_code,full_name,normalized_name,department_id,assigned_department_id,designation,primary_role,employment_status,active,date_of_joining,phone,email,source_sheet,source_row,source_raw_text,source_assignment_note,created_at,updated_at',{count:'exact'}).order('full_name').range(start,start+limit-1)
    if (Array.isArray(scopes)) query = query.in('department_id',scopes)
    if (req.query.search) query = query.ilike('full_name',`%${String(req.query.search).slice(0,80)}%`)
    if (req.query.needs_completion === 'true') query = query.or('employment_status.eq.unspecified,phone.is.null,email.is.null,date_of_joining.is.null')
    if (req.query.active === 'true') query = query.eq('active',true)
    const result = await query
    const rows = checkDb(result, 'Could not load factory employees') || []
    const departments = await supabase.from('factory_departments').select('id,name').in('id',[...new Set(rows.map((row)=>row.department_id))])
    const names = new Map((checkDb(departments,'Could not load department names')||[]).map((row)=>[row.id,row.name]))
    return res.json({ data: rows.map((row)=>({...row,department_name:names.get(row.department_id)||''})), count: result.count || 0, page, limit })
  } catch (error) { return sendError(res, error) }
})

router.patch('/employees/:id', requireFactoryAccess({ roles:['admin','hr_attendance'] }), async (req,res) => {
  try {
    if (!uuid.test(req.params.id)) return res.status(400).json({error:'Invalid employee identifier.'})
    const current = checkDb(await supabase.from('factory_employees').select('id,department_id').eq('id',req.params.id).maybeSingle(),'Could not load employee')
    if (!current) return res.status(404).json({error:'Employee not found.'})
    if (!req.factory.isAdmin && !req.factory.departmentIds.includes(current.department_id)) return res.status(403).json({error:'Your factory department access does not include this employee.'})
    const input = req.body || {}
    const update = { updated_at:new Date().toISOString(), updated_by:req.factory.userId }
    for (const key of ['full_name','designation','phone','email','date_of_joining','notes']) if (Object.hasOwn(input,key)) update[key] = input[key] === '' ? null : input[key]
    if(Object.hasOwn(input,'full_name')){
      update.full_name=String(input.full_name||'').trim().replace(/\s+/g,' ')
      if(!update.full_name)return res.status(400).json({error:'Employee name cannot be blank.'})
      update.normalized_name=normalizeName(update.full_name)
    }
    if (Object.hasOwn(input,'employment_status')) {
      if (!['permanent','temporary','contract','unspecified'].includes(input.employment_status)) return res.status(400).json({error:'Choose a valid employment status.'})
      update.employment_status = input.employment_status
    }
    if (Object.hasOwn(input,'primary_role')) {
      if (!['operator','helper','supervisor','staff','other'].includes(input.primary_role)) return res.status(400).json({error:'Choose a valid primary role.'})
      update.primary_role = input.primary_role
    }
    if (Object.hasOwn(input,'active')) update.active = Boolean(input.active)
    const row = checkDb(await supabase.from('factory_employees').update(update).eq('id',req.params.id).select().single(),'Could not update employee')
    return res.json({employee:row})
  } catch (error) { return sendError(res,error) }
})

router.post('/employees',requireFactoryAccess({roles:['admin','hr_attendance']}),async(req,res)=>{
  try{
    const body=req.body||{}
    if(!uuid.test(String(body.department_id||'')))return res.status(400).json({error:'Choose a department.'})
    const fullName=String(body.full_name||'').trim().replace(/\s+/g,' ')
    if(!fullName)return res.status(400).json({error:'Enter the employee name.'})
    if(!req.factory.isAdmin&&!req.factory.departmentIds.includes(body.department_id))return res.status(403).json({error:'Your factory department access does not include this department.'})
    const payload={...body,full_name:fullName,normalized_name:normalizeName(fullName)}
    const result=await supabase.rpc('factory_create_employee',{p_actor_id:req.factory.userId,p_data:payload})
    if(result.error)throw Object.assign(new Error(result.error.message),{code:result.error.code,status:result.error.code==='42501'?403:400})
    return res.status(201).json({employee:result.data})
  }catch(error){return sendError(res,error)}
})

router.get('/machines', activeRole, async (req, res) => {
  try {
    const { page, limit, start } = pageValues(req)
    const scopes = scopeDepartments(req,req.query.department_id)
    if (Array.isArray(scopes) && !scopes.length) return res.json({data:[],count:0,page,limit})
    let query = supabase.from('factory_machines').select('id,department_id,machine_no,name,machine_type,capacity,capacity_unit,kind,operational_status,maintenance_notes,active,source_sheet,source_row,updated_at',{count:'exact'}).order('department_id').order('machine_no').range(start,start+limit-1)
    if (Array.isArray(scopes)) query=query.in('department_id',scopes)
    const result=await query
    const data=checkDb(result,'Could not load factory machines')||[]
    const departments=await supabase.from('factory_departments').select('id,name').in('id',[...new Set(data.map((row)=>row.department_id))])
    const names=new Map((checkDb(departments,'Could not load department names')||[]).map((row)=>[row.id,row.name]))
    return res.json({data:data.map((row)=>({...row,department_name:names.get(row.department_id)||''})),count:result.count||0,page,limit})
  } catch(error){return sendError(res,error)}
})

router.post('/machines',adminOnly,async(req,res)=>{
  try{
    const body=req.body||{}
    if(!uuid.test(String(body.department_id||'')))return res.status(400).json({error:'Choose a department.'})
    const machineNo=String(body.machine_no||'').trim()
    const name=String(body.name||'').trim()
    if(!machineNo||!name)return res.status(400).json({error:'Enter a machine or work-area number and name.'})
    const statuses=['running','idle','under_maintenance','breakdown','not_operational','not_specified']
    const kind=body.kind||'machine'
    if(!['machine','work_area'].includes(kind)||!statuses.includes(body.operational_status||'not_specified'))return res.status(400).json({error:'Choose a valid machine kind and status.'})
    const capacity=body.capacity===''||body.capacity===undefined||body.capacity===null?null:Number(body.capacity)
    if(capacity!==null&&(!Number.isFinite(capacity)||capacity<0))return res.status(400).json({error:'Capacity must be zero or greater.'})
    const row=checkDb(await supabase.from('factory_machines').insert({department_id:body.department_id,machine_no:machineNo,name,machine_type:body.machine_type||null,capacity,capacity_unit:body.capacity_unit||null,kind,operational_status:body.operational_status||'not_specified',maintenance_notes:body.maintenance_notes||null,created_by:req.factory.userId,updated_by:req.factory.userId}).select().single(),'Could not create machine or work area')
    return res.status(201).json({machine:row})
  }catch(error){return sendError(res,error)}
})

router.patch('/machines/:id',adminOnly,async(req,res)=>{
  try{
    if(!uuid.test(req.params.id))return res.status(400).json({error:'Invalid machine identifier.'})
    const input=req.body||{}
    const update={updated_at:new Date().toISOString(),updated_by:req.factory.userId}
    for(const key of ['machine_no','name','machine_type','capacity_unit','maintenance_notes'])if(Object.hasOwn(input,key))update[key]=input[key]===''?null:String(input[key]).trim()
    if(Object.hasOwn(input,'capacity')){
      const value=input.capacity===''||input.capacity===null?null:Number(input.capacity)
      if(value!==null&&(!Number.isFinite(value)||value<0))return res.status(400).json({error:'Capacity must be zero or greater.'})
      update.capacity=value
    }
    if(Object.hasOwn(input,'kind')){if(!['machine','work_area'].includes(input.kind))return res.status(400).json({error:'Choose machine or work area.'});update.kind=input.kind}
    if(Object.hasOwn(input,'operational_status')){if(!['running','idle','under_maintenance','breakdown','not_operational','not_specified'].includes(input.operational_status))return res.status(400).json({error:'Choose a valid machine status.'});update.operational_status=input.operational_status}
    if(Object.hasOwn(input,'active'))update.active=Boolean(input.active)
    const row=checkDb(await supabase.from('factory_machines').update(update).eq('id',req.params.id).select().single(),'Could not update machine or work area')
    return res.json({machine:row})
  }catch(error){return sendError(res,error)}
})

router.get('/shifts', activeRole, async (_req,res)=>{
  try { const data=checkDb(await supabase.from('factory_shifts').select('*').order('start_time'),'Could not load factory shifts')||[]; return res.json({data}) }
  catch(error){return sendError(res,error)}
})

router.patch('/shifts/:id', adminOnly, async (req,res)=>{
  try {
    if (!uuid.test(req.params.id)) return res.status(400).json({error:'Invalid shift identifier.'})
    const body=req.body||{}
    const start=body.start_time
    const end=body.end_time
    const time=/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/
    if (!time.test(String(start||'')) || !time.test(String(end||'')) || start.slice(0,5)===end.slice(0,5)) return res.status(400).json({error:'Enter distinct shift start and end times in 24-hour format.'})
    if (typeof body.crosses_midnight!=='boolean' || body.crosses_midnight !== (start.slice(0,5)>end.slice(0,5))) return res.status(400).json({error:'Crosses midnight must match the entered shift times.'})
    const update={start_time:start,end_time:end,crosses_midnight:body.crosses_midnight,updated_at:new Date().toISOString(),updated_by:req.factory.userId}
    for(const field of ['grace_minutes','early_out_tolerance_minutes','break_minutes','regular_minutes']) if(Object.hasOwn(body,field)){
      const value=body[field]===''||body[field]===null?null:Number(body[field])
      if(value!==null&&(!Number.isInteger(value)||value<0||(field==='regular_minutes'&&value===0)))return res.status(400).json({error:`Enter a valid ${field.replace('_',' ')} value or leave it blank.`})
      update[field]=value
    }
    if(Object.hasOwn(body,'active')) update.active=Boolean(body.active)
    const shift=checkDb(await supabase.from('factory_shifts').update(update).eq('id',req.params.id).select().single(),'Could not update shift')
    return res.json({shift})
  }catch(error){return sendError(res,error)}
})

router.get('/role-mappings', activeRole, async (_req,res)=>{
  try { const data=checkDb(await supabase.from('factory_designation_role_mappings').select('*').order('designation'),'Could not load designation mappings')||[]; return res.json({data}) }
  catch(error){return sendError(res,error)}
})

router.put('/role-mappings', adminOnly, async (req,res)=>{
  try { const row=await updateRoleMapping(req.body?.designation,req.body?.primary_role,req.factory.userId); return res.json({mapping:row}) }
  catch(error){return sendError(res,error)}
})

router.get('/access/users',adminOnly,async(_req,res)=>{
  try{
    const accounts=checkDb(await supabase.rpc('team_list_accounts'),'Could not list portal accounts')||[]
    const ids=accounts.map((row)=>row.user_id)
    if(!ids.length)return res.json({data:[]})
    const [roles,departments]=await Promise.all([
      supabase.from('factory_user_roles').select('user_id,role,active').in('user_id',ids),
      supabase.from('factory_user_departments').select('user_id,department_id').in('user_id',ids).eq('active',true),
    ])
    const roleRows=checkDb(roles,'Could not load factory roles')||[]
    const departmentRows=checkDb(departments,'Could not load factory department grants')||[]
    return res.json({data:accounts.map((account)=>({user_id:account.user_id,email:account.email,roles:roleRows.filter((x)=>x.user_id===account.user_id),department_ids:departmentRows.filter((x)=>x.user_id===account.user_id).map((x)=>x.department_id)}))})
  }catch(error){return sendError(res,error)}
})

router.put('/access/users/:userId',adminOnly,async(req,res)=>{
  try{
    if(!uuid.test(req.params.userId))return res.status(400).json({error:'Invalid portal user identifier.'})
    const roles=Array.isArray(req.body?.roles)?[...new Set(req.body.roles)]:[]
    const departmentIds=Array.isArray(req.body?.department_ids)?[...new Set(req.body.department_ids)]:[]
    if(roles.some((role)=>!allowedMasterRoles.includes(role)&&role!=='admin'))return res.status(400).json({error:'One or more factory roles are invalid.'})
    if(roles.includes('admin')&&!req.factory.isSuperAdmin)return res.status(403).json({error:'Only an existing portal super-admin may grant the factory admin role.'})
    if(departmentIds.some((id)=>!uuid.test(id)))return res.status(400).json({error:'One or more department identifiers are invalid.'})
    const existing=checkDb(await supabase.from('factory_user_roles').select('role').eq('user_id',req.params.userId),'Could not load current roles')||[]
    if(existing.some((row)=>row.role==='admin')&&!roles.includes('admin')&&!req.factory.isSuperAdmin)return res.status(403).json({error:'Only a portal super-admin may revoke a factory admin role.'})
    const result=await supabase.rpc('factory_set_user_access',{p_actor_id:req.factory.userId,p_target_user_id:req.params.userId,p_roles:roles,p_department_ids:departmentIds,p_can_manage_admin:req.factory.isSuperAdmin})
    if(result.error)throw Object.assign(new Error(result.error.message),{code:result.error.code,status:result.error.code==='42501'?403:400})
    return res.json({saved:true})
  }catch(error){return sendError(res,error)}
})

router.post('/import/preview',adminOnly,upload.single('workbook'),async(req,res)=>{
  try{
    if(!req.file)return res.status(400).json({error:'Choose the department register workbook (.xlsx).'})
    if(!req.file.originalname.toLowerCase().endsWith('.xlsx'))return res.status(400).json({error:'Only .xlsx workbooks are supported.'})
    const preview=await buildWorkbookPreview(req.file.buffer,req.file.originalname)
    return res.json(preview)
  }catch(error){return sendError(res,error)}
})

router.post('/import/commit',adminOnly,upload.single('workbook'),async(req,res)=>{
  try{
    if(!req.file)return res.status(400).json({error:'Re-select the workbook to confirm the import.'})
    if(!req.file.originalname.toLowerCase().endsWith('.xlsx'))return res.status(400).json({error:'Only .xlsx workbooks are supported.'})
    let decisions
    try{decisions=JSON.parse(String(req.body?.decisions||'{}'))}catch{return res.status(400).json({error:'Duplicate decisions are not valid JSON.'})}
    const preview=await buildWorkbookPreview(req.file.buffer,req.file.originalname)
    const requestedHash=String(req.body?.file_hash||'')
    if(preview.file_hash!==requestedHash)return res.status(409).json({error:'The workbook changed after preview. Review the refreshed preview before importing.',code:'FACTORY_PREVIEW_STALE'})
    if(String(req.body?.role_mapping_hash||'')!==preview.role_mapping_hash)return res.status(409).json({error:'Designation mappings changed after preview. Review the refreshed preview before importing.',code:'FACTORY_MAPPINGS_STALE'})
    if(preview.already_imported)return res.json({import_batch_id:preview.previous_import_batch_id,already_imported:true})
    // Re-run all preview decisions against the freshly parsed file; never trust
    // employee or department records submitted from the browser.
    makeCommitPayload(preview,decisions,req.factory.userId)
    const result=await commitWorkbook(preview,decisions,req.factory.userId)
    return res.json(result)
  }catch(error){return sendError(res,error)}
})

module.exports=router
