import test from 'node:test'
import assert from 'node:assert/strict'
import { movementPayload, productPayload } from '../stockFormPayloads.js'
import { PIPE_PRODUCT_NAMES } from '../pipeProductNames.js'

test('pipe product selector is populated from the workbook PARTICULAR entries', () => {
  assert.equal(PIPE_PRODUCT_NAMES.length, 62)
  assert.ok(PIPE_PRODUCT_NAMES.includes('1 DELUXE (C)"'))
  assert.ok(PIPE_PRODUCT_NAMES.includes('6" HAEVY'))
})

test('Add product payload contains the selected workbook name and no removed or movement fields', () => {
  const payload = productPayload({ product_name: ' 1 DELUXE (C)" ', minimum_stock: '12', unit: 'pcs' })
  assert.deepEqual(payload, { product_name: '1 DELUXE (C)"', minimum_stock: 12, unit: 'pcs' })
  assert.equal('product_code' in payload, false)
  assert.equal('category' in payload, false)
  assert.equal('size' in payload, false)
  assert.equal('transaction_type' in payload, false)
  assert.equal('quantity' in payload, false)
  assert.throws(() => productPayload({ product_name: '' }), /Choose a pipe product name/)
})

test('Record movement payload selects an existing product and contains movement fields only', () => {
  const payload = movementPayload({ transaction_type: 'production', quantity: '5.25', transaction_date: '2026-12-07T10:30', location: 'Factory', reference_number: 'PROD-1', remarks: 'Morning shift' }, 'product-123')
  assert.deepEqual(payload, { product_id: 'product-123', transaction_type: 'production', quantity: 5.25, transaction_date: new Date('2026-12-07T10:30').toISOString(), location: 'Factory', reference_number: 'PROD-1', remarks: 'Morning shift' })
  assert.equal('product_name' in payload, false)
  assert.throws(() => movementPayload({ transaction_type: 'dispatch', quantity: 2, transaction_date: '2026-12-07T10:30', location: 'Factory' }, ''), /Select an existing product/)
  assert.throws(() => movementPayload({ transaction_type: 'dispatch', quantity: 2, transaction_date: '2026-12-07T10:30', location: '' }, 'product-123'), /Location is required/)
})
