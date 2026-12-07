import test from 'node:test'
import assert from 'node:assert/strict'
import { movementPayload, productPayload } from '../stockFormPayloads.js'

test('Add product payload contains product fields and no movement fields', () => {
  const payload = productPayload({ product_code: ' SKU-1 ', product_name: ' Pipe 1 inch ', category: 'Pipes', size: '1 inch', minimum_stock: '12', unit: 'pcs' })
  assert.deepEqual(payload, { product_code: 'SKU-1', product_name: 'Pipe 1 inch', category: 'Pipes', size: '1 inch', minimum_stock: 12, unit: 'pcs' })
  assert.equal('transaction_type' in payload, false)
  assert.equal('quantity' in payload, false)
  assert.throws(() => productPayload({ product_code: '', product_name: 'Pipe' }), /required/)
})

test('Record movement payload selects an existing product and contains movement fields only', () => {
  const payload = movementPayload({ transaction_type: 'production', quantity: '5.25', transaction_date: '2026-12-07T10:30', location: 'Factory', reference_number: 'PROD-1', remarks: 'Morning shift' }, 'product-123')
  assert.deepEqual(payload, { product_id: 'product-123', transaction_type: 'production', quantity: 5.25, transaction_date: new Date('2026-12-07T10:30').toISOString(), location: 'Factory', reference_number: 'PROD-1', remarks: 'Morning shift' })
  assert.equal('product_code' in payload, false)
  assert.equal('product_name' in payload, false)
  assert.throws(() => movementPayload({ transaction_type: 'dispatch', quantity: 2, transaction_date: '2026-12-07T10:30', location: 'Factory' }, ''), /Select an existing product/)
  assert.throws(() => movementPayload({ transaction_type: 'dispatch', quantity: 2, transaction_date: '2026-12-07T10:30', location: '' }, 'product-123'), /Location is required/)
})
