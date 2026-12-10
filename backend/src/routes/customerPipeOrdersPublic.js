const express = require('express');
const crypto = require('crypto');
const { supabase, isAvailable } = require('../database/supabaseClient');
const { kycSubmitLimiter } = require('../middleware/rateLimiterMiddleware');
const { requireModule } = require('../security/teamAccess');
const { mutationLimiter } = require('../middleware/rateLimiterMiddleware');
const ExcelJS = require('exceljs');
const { priceOrder } = require('../orders/orderPricing');

const router = express.Router();
const staffRouter = express.Router();
const clean = (value, max) => String(value || '').trim().slice(0, max);
const fail = (res, error, status = 400) => res.status(status).json({ error: error.message || String(error) });
staffRouter.use(requireModule('orders'), mutationLimiter);
staffRouter.get('/', async (_req, res) => {
  if (!isAvailable()) return res.status(503).json({ error: 'Orders are temporarily unavailable.' });
  const cleanup = await supabase.from('customer_pipe_orders').delete().eq('status', 'dispatched');
  if (cleanup.error) return fail(res, cleanup.error, 500);
  const { data, error } = await supabase.from('customer_pipe_orders').select('id,reference,customer_name,mobile,email,delivery_location,billing_address,shipping_address,gst_number,pincode,items,remarks,status,submitted_at,updated_at').in('status', ['received', 'approved']).order('submitted_at', { ascending: false });
  if (error) return fail(res, error, 500);
  return res.json({ orders: (data || []).map(priceOrder) });
});
staffRouter.get('/export/excel', async (_req, res) => {
  if (!isAvailable()) return res.status(503).json({ error: 'Orders are temporarily unavailable.' });
  try {
    const cleanup = await supabase.from('customer_pipe_orders').delete().eq('status', 'dispatched');
    if (cleanup.error) throw cleanup.error;
    const { data, error } = await supabase.from('customer_pipe_orders').select('reference,customer_name,mobile,email,delivery_location,billing_address,shipping_address,gst_number,pincode,items,remarks,status,submitted_at').in('status', ['received', 'approved']).order('submitted_at', { ascending: false });
    if (error) throw error;
    const orders = (data || []).map(priceOrder);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Sudarshan Pipes';
    const sheet = workbook.addWorksheet('Customer Orders');
    sheet.columns = [
      { header: 'Order Reference', key: 'reference', width: 18 }, { header: 'Order Stage', key: 'status', width: 20 },
      { header: 'Received At', key: 'submitted_at', width: 22 }, { header: 'Customer', key: 'customer_name', width: 26 },
      { header: 'Mobile', key: 'mobile', width: 16 }, { header: 'Email', key: 'email', width: 28 },
      { header: 'Delivery Address', key: 'delivery_location', width: 38 }, { header: 'Class', key: 'pipe_class', width: 20 },
      { header: 'Inches', key: 'inches', width: 12 }, { header: 'Quantity', key: 'quantity', width: 13 },
      { header: 'Unit', key: 'unit', width: 14 }, { header: 'Pieces per Bundle', key: 'pieces_per_bundle', width: 18 },
      { header: 'MRP per 3m Piece (INR)', key: 'rate_per_piece', width: 23 }, { header: 'Line Total (INR)', key: 'line_total', width: 18 },
      { header: 'Order Total (INR)', key: 'order_total', width: 18 }, { header: 'Additional Requirements', key: 'remarks', width: 40 },
    ];
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17365D' } };
    for (const order of orders) {
      for (const item of order.items) sheet.addRow({
        reference: order.reference, status: ({ received: 'Order Received', approved: 'Order Approved', dispatched: 'Order Dispatched' })[order.status] || order.status,
        submitted_at: order.submitted_at ? new Date(order.submitted_at) : null, customer_name: order.customer_name,
        mobile: order.mobile, email: order.email, delivery_location: order.delivery_location,
        pipe_class: item.pipe_class, inches: Number(item.inches), quantity: Number(item.quantity),
        unit: item.unit === 'pcs' ? 'Pieces' : 'Bundles', pieces_per_bundle: item.pieces_per_bundle,
        rate_per_piece: item.rate_per_piece, line_total: item.line_total, order_total: order.estimated_total,
        remarks: order.remarks,
      });
    }
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.autoFilter = { from: 'A1', to: 'P1' };
    for (const row of sheet.iterateRows({ includeEmpty: false })) {
      for (const column of ['M', 'N', 'O']) row.getCell(column.charCodeAt(0) - 64).numFmt = '₹#,##0.00';
    }
    const summary = workbook.addWorksheet('Stage Summary');
    summary.addRow(['Order Stage', 'Order Count', 'Estimated Total (INR)', 'Orders Missing Price']);
    summary.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    summary.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17365D' } };
    for (const [key, label] of [['received','Order Received'],['approved','Order Approved']]) {
      const rows = orders.filter((order) => order.status === key);
      summary.addRow([label, rows.length, rows.reduce((sum, order) => sum + (order.estimated_total ?? 0), 0), rows.filter((order) => order.estimated_total == null).length]);
    }
    summary.addRow(['Active orders', orders.length, orders.reduce((sum, order) => sum + (order.estimated_total ?? 0), 0), orders.filter((order) => order.estimated_total == null).length]);
    summary.columns = [{ width: 24 }, { width: 16 }, { width: 26 }, { width: 24 }];
    summary.getColumn(3).numFmt = '₹#,##0.00';
    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Disposition', 'attachment; filename="customer-orders.xlsx"');
    return res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').send(Buffer.from(buffer));
  } catch (error) { return fail(res, error, 500); }
});
staffRouter.patch('/:id/status', async (req, res) => {
  const status = clean(req.body?.status, 20);
  if (!['approved','dispatched'].includes(status)) return res.status(400).json({ error: 'Choose Approve order or Dispatch order.' });
  if (status === 'dispatched') {
    const { data, error } = await supabase.from('customer_pipe_orders').delete().eq('id', req.params.id).eq('status', 'approved').select('id,reference').maybeSingle();
    if (error) return fail(res, error, 500);
    if (!data) return res.status(409).json({ error: 'Only an approved order can be dispatched. It may already be completed.' });
    return res.json({ completed: true, order: data });
  }
  const { data, error } = await supabase.from('customer_pipe_orders').update({ status: 'approved', updated_at: new Date().toISOString() }).eq('id', req.params.id).eq('status', 'received').select('id,reference,status,updated_at').maybeSingle();
  if (error) return fail(res, error, 500);
  if (data) return res.json({ order: data });
  const existing = await supabase.from('customer_pipe_orders').select('id,reference,status,updated_at').eq('id', req.params.id).maybeSingle();
  if (existing.error) return fail(res, existing.error, 500);
  if (!existing.data) return res.status(404).json({ error: 'Order not found.' });
  if (existing.data.status !== 'approved') return res.status(409).json({ error: 'This order can no longer be approved.' });
  return res.json({ order: existing.data });
});
router.post('/', kycSubmitLimiter, async (req, res) => {
  if (!isAvailable()) return res.status(503).json({ error: 'Order requests are temporarily unavailable.' });
  const body = req.body || {};
  const customer_name = clean(body.customer_name, 120);
  const mobile = clean(body.mobile, 16).replace(/\D/g, '');
  const email = clean(body.email, 180).toLowerCase() || null;
    const delivery_location = clean(body.delivery_location, 500)
  const billing_address = clean(body.billing_address, 500) || null
  const shipping_address = clean(body.shipping_address, 500) || null
  const gst_number = clean(body.gst_number, 15).toUpperCase() || null
  const pincode = clean(body.pincode, 6).replace(/\D/g, '') || null
;
  const items = Array.isArray(body.items) ? body.items.slice(0, 30).map((item) => ({ pipe_class: clean(item?.pipe_class, 60), inches: clean(item?.inches, 8), quantity: Number(item?.quantity), unit: clean(item?.unit, 24) })) : [];
  const remarks = clean(body.remarks, 1000) || null;
  const classes = ['V4','Eco','Deluxe','Super Deluxe','Deluxe Plus','Ultra Deluxe','Gold','Heavy','Super Heavy','Ultra Heavy'];
  const inches = ['1.00','1.25','1.50','2.00','2.50','3.00','4.00'];
  if (customer_name.length < 2 || !/^[6-9]\d{9}$/.test(mobile) || (gst_number && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gst_number)) || (pincode && !/^[1-9][0-9]{5}$/.test(pincode)) || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) || delivery_location.length < 4 || !items.length || items.some((item) => !classes.includes(item.pipe_class) || !inches.includes(item.inches) || !Number.isFinite(item.quantity) || item.quantity <= 0 || item.quantity > 999999999 || Math.round(item.quantity * 1000) !== item.quantity * 1000 || !['pcs','bundles'].includes(item.unit))) return res.status(400).json({ error: 'Please check your name, mobile, delivery location, GST number, pincode, pipe details and quantity.' });
  const reference = `PO-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  try {
    const { data, error } = await supabase.from('customer_pipe_orders').insert({ reference, customer_name, mobile, email, delivery_location, billing_address, shipping_address, gst_number, pincode, items, remarks, submitter_ip: req.ip, submitter_user_agent: clean(req.get('user-agent'), 500) }).select('reference').single();
    if (error) throw error;
    return res.status(201).json({ ok: true, reference: data.reference });
  } catch (error) { console.error('[customer-pipe-order] save failed:', error.message); return res.status(500).json({ error: 'Your enquiry could not be saved. Please try again.' }); }
});
module.exports = router;
module.exports.staffRouter = staffRouter;
