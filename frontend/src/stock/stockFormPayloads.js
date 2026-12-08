const MOVEMENT_TYPES = new Set(['production', 'received', 'dispatch', 'adjustment'])

export function productPayload(values) {
  const product_name = String(values.product_name || '').trim()
  const minimum_stock = Number(values.minimum_stock || 0)
  if (!product_name) throw new Error('Choose a pipe product name.')
  if (!Number.isFinite(minimum_stock) || minimum_stock < 0) throw new Error('Minimum stock must be zero or greater.')
  return {
    product_name,
    minimum_stock,
    unit: String(values.unit || 'pcs').trim() || 'pcs',
  }
}

export function movementPayload(values, selectedProductId) {
  const quantity = Number(values.quantity)
  if (!selectedProductId) throw new Error('Select an existing product.')
  if (!MOVEMENT_TYPES.has(values.transaction_type)) throw new Error('Select a valid movement type.')
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Quantity must be greater than zero.')
  if (!values.transaction_date || Number.isNaN(Date.parse(values.transaction_date))) throw new Error('Enter a valid transaction date.')
  if (!String(values.location || '').trim()) throw new Error('Location is required.')
  return {
    product_id: selectedProductId,
    transaction_type: values.transaction_type,
    quantity,
    transaction_date: new Date(values.transaction_date).toISOString(),
    location: String(values.location).trim(),
    reference_number: String(values.reference_number || '').trim(),
    remarks: String(values.remarks || '').trim(),
  }
}
