'use strict'

function scopeDepartments(req, requested) {
  if (req.factory.isAdmin) return requested ? [requested] : null
  if (!req.factory.departmentIds.length) return []
  if (requested && !req.factory.departmentIds.includes(requested)) return []
  return requested ? [requested] : req.factory.departmentIds
}

module.exports = { scopeDepartments }
