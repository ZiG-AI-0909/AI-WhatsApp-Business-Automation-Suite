const express = require('express');
const crypto = require('crypto');
const { supabase, isAvailable } = require('../database/supabaseClient');
const { kycSubmitLimiter } = require('../middleware/rateLimiterMiddleware');
const { requireModule } = require('../security/teamAccess');
const { mutationLimiter } = require('../middleware/rateLimiterMiddleware');

const router = express.Router();
const staffRouter = express.Router();
const clean = (value, max) => String(value || '').trim().slice(0, max);
const fail = (res, error, status = 400) => res.status(status).json({ error: error.message || String(error) });
staffRouter.use(requireModule('orders'), mutationLimiter);
staffRouter.get('/', async (_req, res) => {
  if (!isAvailable()) return res.status(503).json({ error: 'Orders are temporarily unavailable.' });
  const { data, error } = await supabase.from('customer_pipe_orders').select('id,reference,customer_name,mobile,email,delivery_location,items,remarks,status,submitted_at,updated_at').order('submitted_at', { ascending: false });
  if (error) return fail(res, error, 500);
  return res.json({ orders: data || [] });
});
staffRouter.patch('/:id/status', async (req, res) => {
  const status = clean(req.body?.status, 20);
  if (!['received','approved','dispatched'].includes(status)) return res.status(400).json({ error: 'Choose Received, Approved, or Dispatched.' });
  const { data, error } = await supabase.from('customer_pipe_orders').update({ status, updated_at: new Date().toISOString() }).eq('id', req.params.id).select('id,reference,status,updated_at').maybeSingle();
  if (error) return fail(res, error, 500);
  if (!data) return res.status(404).json({ error: 'Order not found.' });
  return res.json({ order: data });
});
router.post('/', kycSubmitLimiter, async (req, res) => {
  if (!isAvailable()) return res.status(503).json({ error: 'Order requests are temporarily unavailable.' });
  const body = req.body || {};
  const customer_name = clean(body.customer_name, 120);
  const mobile = clean(body.mobile, 16).replace(/\D/g, '');
  const email = clean(body.email, 180).toLowerCase() || null;
  const delivery_location = clean(body.delivery_location, 500);
  const items = Array.isArray(body.items) ? body.items.slice(0, 30).map((item) => ({ pipe_class: clean(item?.pipe_class, 60), inches: clean(item?.inches, 8), quantity: Number(item?.quantity), unit: clean(item?.unit, 24) })) : [];
  const remarks = clean(body.remarks, 1000) || null;
  const classes = ['V4','Eco','Deluxe','Super Deluxe','Deluxe Plus','Ultra Deluxe','Gold','Heavy','Super Heavy','Ultra Heavy'];
  const inches = ['1.00','1.25','1.50','2.00','2.50','3.00','4.00'];
  if (customer_name.length < 2 || !/^[6-9]\d{9}$/.test(mobile) || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) || delivery_location.length < 4 || !items.length || items.some((item) => !classes.includes(item.pipe_class) || !inches.includes(item.inches) || !Number.isFinite(item.quantity) || item.quantity <= 0 || item.quantity > 999999999 || Math.round(item.quantity * 1000) !== item.quantity * 1000 || !['pcs','bundles'].includes(item.unit))) return res.status(400).json({ error: 'Please check your name, 10-digit mobile, delivery location, pipe details and quantity.' });
  const reference = `PO-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  try {
    const { data, error } = await supabase.from('customer_pipe_orders').insert({ reference, customer_name, mobile, email, delivery_location, items, remarks, submitter_ip: req.ip, submitter_user_agent: clean(req.get('user-agent'), 500) }).select('reference').single();
    if (error) throw error;
    return res.status(201).json({ ok: true, reference: data.reference });
  } catch (error) { console.error('[customer-pipe-order] save failed:', error.message); return res.status(500).json({ error: 'Your enquiry could not be saved. Please try again.' }); }
});
module.exports = router;
module.exports.staffRouter = staffRouter;
