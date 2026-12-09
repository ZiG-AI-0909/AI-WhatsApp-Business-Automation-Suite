const { supabase, isAvailable } = require('../database/supabaseClient')
const { superAdminEmails } = require('../security/teamAccess')

function isFactorySuperAdmin(req) {
  const email = String(req.user?.email || '').toLowerCase()
  return Boolean(req.access?.superAdmin || superAdminEmails().includes(email))
}

async function factoryPrincipal(req) {
  if (!isAvailable() || !supabase) {
    const error = new Error('Factory database is not configured.')
    error.status = 503
    throw error
  }
  const userId = req.user?.authId
  if (!userId || !/^[0-9a-f-]{36}$/i.test(userId)) {
    const error = new Error('A verified portal user is required for factory access.')
    error.status = 401
    throw error
  }
  let superAdmin = isFactorySuperAdmin(req)
  if (!superAdmin) {
    const { data: teamMember, error: teamError } = await supabase.from('team_members').select('is_super_admin').eq('user_id',userId).maybeSingle()
    if (teamError) throw teamError
    superAdmin = Boolean(teamMember?.is_super_admin)
  }
  const [{ data: roleRows, error: rolesError }, { data: grants, error: grantsError }] = await Promise.all([
    supabase.from('factory_user_roles').select('role,active').eq('user_id', userId).eq('active', true),
    supabase.from('factory_user_departments').select('department_id').eq('user_id', userId).eq('active', true),
  ])
  if (rolesError) throw rolesError
  if (grantsError) throw grantsError
  let roles = roleRows || []
  if (superAdmin && !roles.some((row) => row.role === 'admin')) {
    const { error } = await supabase.from('factory_user_roles').upsert({ user_id: userId, role: 'admin', active: true, granted_by: userId }, { onConflict: 'user_id,role' })
    if (error) throw error
    roles = [...roles,{role:'admin',active:true}]
  }
  const activeRoles = (roles || []).map((row) => row.role)
  return {
    userId,
    roles: activeRoles,
    role: activeRoles.includes('admin') ? 'admin' : activeRoles[0] || null,
    isAdmin: activeRoles.includes('admin'),
    isSuperAdmin: superAdmin,
    departmentIds: [...new Set((grants || []).map((row) => row.department_id))],
  }
}

function requireFactoryAccess({ roles = [], adminOnly = false, optional = false } = {}) {
  return async (req, res, next) => {
    try {
      const principal = await factoryPrincipal(req)
      req.factory = principal
      if (optional && !principal.roles.length) return next()
      if (!principal.roles.length) return res.status(403).json({ error: 'You do not have a factory role. Ask a factory administrator for access.', code: 'FACTORY_ROLE_REQUIRED' })
      if (adminOnly && !principal.isAdmin) return res.status(403).json({ error: 'Factory administrator access is required.', code: 'FACTORY_ADMIN_REQUIRED' })
      if (roles.length && !principal.roles.some((role) => roles.includes(role)) && !principal.isAdmin) {
        return res.status(403).json({ error: 'Your factory role cannot use this action.', code: 'FACTORY_ROLE_FORBIDDEN' })
      }
      next()
    } catch (error) {
      console.error('[factory] access check failed:', error.message)
      res.status(error.status || 503).json({ error: error.status ? error.message : 'Could not verify factory access. Confirm the Phase 2 migration is installed.', code: error.status ? 'FACTORY_ACCESS_REQUIRED' : 'FACTORY_ACCESS_CHECK_FAILED' })
    }
  }
}

module.exports = { factoryPrincipal, requireFactoryAccess, isFactorySuperAdmin }
