const express = require('express');
const multer = require('multer');
const ExcelJS = require('exceljs');
const crypto = require('crypto');
const { supabase, isAvailable } = require('../database/supabaseClient');
const { priceOrder } = require('../orders/orderPricing');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
const fail = (res, error, status = 400) => res.status(status).json({ error: error.message || String(error) });
const db = async (query) => { const result = await query; if (result.error) throw result.error; return result.data; };
const num = (value, label = 'Quantity') => {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || Math.round(n * 1000) !== n * 1000) throw new Error(`${label} must be a non-negative number with at most 3 decimal places.`);
  return n;
};
const productCode = (name, row) => `XLS-${String(row).padStart(3, '0')}`;
const scalar = (cell) => {
  const v = cell?.value;
  if (v && typeof v === 'object') {
    if (v.error || (typeof v.result === 'string' && v.result.startsWith('#'))) return { value: null, error: String(v.error || v.result) };
    if (v.result !== undefined) return scalar({ value: v.result });
    if (v.sharedFormula || v.formula) return { value: null, error: 'Formula has no cached result' };
    return { value: v.text || null };
  }
  if (typeof v === 'string' && v.startsWith('#')) return { value: null, error: v };
  return { value: v ?? null };
};
const asQty = (sheet, row, col, errors) => {
  const parsed = scalar(sheet.getRow(row).getCell(col));
  if (parsed.error) { errors.push(`${sheet.getColumn(col).letter}: ${parsed.error}`); return 0; }
  if (parsed.value === null || parsed.value === '') return 0;
  const n = Number(parsed.value);
  if (!Number.isFinite(n) || n < 0) { errors.push(`${sheet.getColumn(col).letter}: invalid quantity`); return 0; }
  return Math.round(n * 1000) / 1000;
};
const heading = (s, row, col) => String(s.getRow(row).getCell(col).value || '').trim();
async function readAll(table, owner, select, orderColumn = 'created_at') {
  const rows = [];
  for (let start = 0; ; start += 1000) {
    const page = await db(supabase.from(table).select(select).eq('owner_id', owner).order(orderColumn, { ascending: false }).range(start, start + 999));
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

router.get('/', async (req, res) => {
  if (!isAvailable()) return res.status(503).json({ error: 'Supabase is not configured.' });
  try {
    const owner = req.user.id;
    const [products, locations, transactions, allocations] = await Promise.all([
      readAll('stock_products', owner, '*', 'product_name'),
      readAll('stock_locations', owner, '*', 'location_name'),
      readAll('stock_transactions', owner, '*', 'transaction_date'),
      readAll('stock_allocations', owner, '*', 'created_at'),
    ]);
    const balances = products.map((product) => {
      let opening = 0, received = 0, dispatched = 0, adjustments = 0;
      for (const tx of transactions) if (tx.product_id === product.id) {
        const q = Number(tx.quantity);
        if (tx.transaction_type === 'opening_stock') opening += q;
        else if (['production', 'received'].includes(tx.transaction_type)) received += q;
        else if (tx.transaction_type === 'transfer' && tx.destination_location_id == null) received += q;
        else if (tx.transaction_type === 'dispatch') dispatched += q;
        else if (tx.transaction_type === 'adjustment') adjustments += q;
      }
      const closing = Math.round((opening + received + adjustments - dispatched) * 1000) / 1000;
      const allocated = allocations.filter((a) => a.product_id === product.id && a.status === 'allocated').reduce((sum, a) => sum + Number(a.allocated_quantity), 0);
      const pending = allocations.filter((a) => a.product_id === product.id && a.status === 'pending').reduce((sum, a) => sum + Number(a.allocated_quantity), 0);
      const running = Math.round((closing - allocated) * 1000) / 1000;
      const available = Math.round((running - pending) * 1000) / 1000;
      return { ...product, opening_balance: opening, received, dispatched, closing_stock: closing, running_stock: running, allocated_stock: allocated, pending_stock: pending, available_stock: available, status: available <= 0 ? 'Out of Stock' : available <= Number(product.minimum_stock) ? 'Low Stock' : 'In Stock' };
    });
    return res.json({ products: balances, locations, transactions, allocations });
  } catch (error) { return fail(res, error, 500); }
});

const partyKey = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();

// A party often raises several enquiries. The production sheet merges them into
// one block per business name, with pipe quantities totalled across enquiries.
function groupProductionOrders(orders) {
  const groups = new Map();
  for (const order of orders) {
    const key = partyKey(order.customer_name);
    if (!groups.has(key)) groups.set(key, { party: String(order.customer_name || '').trim(), mobiles: [], references: [], orders: [], items: [], estimated_total: 0, unpriced: false, latest_approval: null });
    const group = groups.get(key);
    group.orders.push(order);
    if (order.mobile && !group.mobiles.includes(order.mobile)) group.mobiles.push(order.mobile);
    group.references.push(order.reference);
    const approvedAt = order.updated_at || order.submitted_at || null;
    if (approvedAt && (!group.latest_approval || approvedAt > group.latest_approval)) group.latest_approval = approvedAt;
    if (order.estimated_total == null) group.unpriced = true; else group.estimated_total += order.estimated_total;
    for (const item of order.items || []) {
      const itemKey = `${item.inches}|${item.pipe_class}|${item.unit}`;
      let total = group.items.find((entry) => entry.key === itemKey);
      if (!total) {
        total = { key: itemKey, inches: item.inches, pipe_class: item.pipe_class, unit: item.unit, quantity: 0, pieces: 0, line_total: 0, unpriced: false, enquiry_lines: 0 };
        group.items.push(total);
      }
      const quantity = Number(item.quantity) || 0;
      const pieces = item.unit === 'bundles' ? quantity * (Number(item.pieces_per_bundle) || 0) : quantity;
      total.quantity += quantity;
      total.pieces += pieces;
      total.enquiry_lines += 1;
      if (item.line_total == null) total.unpriced = true; else total.line_total += item.line_total;
    }
  }
  const round = (value) => Math.round(value * 1000) / 1000;
  return [...groups.values()].map((group) => ({
    ...group,
    order_count: group.orders.length,
    estimated_total: group.unpriced ? null : Math.round(group.estimated_total * 100) / 100,
    items: group.items
      .map((item) => ({ ...item, quantity: round(item.quantity), pieces: round(item.pieces), line_total: item.unpriced ? null : Math.round(item.line_total * 100) / 100 }))
      .sort((a, b) => Number(a.inches) - Number(b.inches) || String(a.pipe_class).localeCompare(String(b.pipe_class))),
  })).map((group) => ({ ...group, pieces_total: round(group.items.reduce((sum, item) => sum + item.pieces, 0)) }))
    .sort((a, b) => String(a.party).localeCompare(String(b.party)));
}

async function productionQueue(status) {
  const { data, error } = await supabase.from('customer_pipe_orders')
    .select('id,reference,customer_name,mobile,email,delivery_location,billing_address,shipping_address,gst_number,pincode,items,remarks,status,submitted_at,updated_at')
    .eq('status', status).order('updated_at', { ascending: true });
  if (error) throw error;
  return (data || []).map(priceOrder);
}
const idList = (value) => [...new Set((Array.isArray(value) ? value : []).map((id) => String(id || '').trim()).filter(Boolean))];

// Customer enquiries approved on the Orders page arrive here as the
// production queue. A party's block can then be approved for dispatch,
// which moves it to the separate dispatch list.
router.get('/production-queue', async (_req, res) => {
  if (!isAvailable()) return res.status(503).json({ error: 'Supabase is not configured.' });
  try {
    const [orders, readyOrders] = await Promise.all([productionQueue('approved'), productionQueue('ready_for_dispatch')]);
    return res.json({ orders, groups: groupProductionOrders(orders), readyOrders, readyGroups: groupProductionOrders(readyOrders) });
  } catch (error) { return fail(res, error, 500); }
});

// Approve every production enquiry of one party for dispatch at once.
router.post('/production-queue/approve-dispatch', async (req, res) => {
  if (!isAvailable()) return res.status(503).json({ error: 'Supabase is not configured.' });
  try {
    const ids = idList(req.body?.ids);
    if (!ids.length) throw new Error('Choose at least one enquiry.');
    const { data, error } = await supabase.from('customer_pipe_orders')
      .update({ status: 'ready_for_dispatch', updated_at: new Date().toISOString() })
      .in('id', ids).eq('status', 'approved').select('id,reference');
    if (error) throw error;
    if (!data?.length) return res.status(409).json({ error: 'These enquiries are no longer in the production queue.' });
    return res.json({ ok: true, moved: data.length });
  } catch (error) { return fail(res, error, 500); }
});

// Party-wise production sheet: one summary and one merged line sheet per party.
// Passing status=ready_for_dispatch (and optionally party=) exports a single
// party that is already approved for dispatch.
router.get('/production-queue/export', async (req, res) => {
  if (!isAvailable()) return res.status(503).json({ error: 'Supabase is not configured.' });
  try {
    const status = req.query.status === 'ready_for_dispatch' ? 'ready_for_dispatch' : 'approved';
    let groups = groupProductionOrders(await productionQueue(status));
    const party = String(req.query.party || '').trim();
    if (party) groups = groups.filter((group) => partyKey(group.party) === partyKey(party));
    if (!groups.length) return res.status(404).json({ error: 'Nothing to export for this party.' });
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Sudarshan Pipes';
    const headerStyle = (row) => { row.font = { bold: true, color: { argb: 'FFFFFFFF' } }; row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF17365D' } }; row.alignment = { vertical: 'middle' }; };
    const bandStyle = (row) => { row.font = { bold: true, size: 12 }; row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCE6F1' } }; };
    const totalStyle = (row) => { row.font = { bold: true }; row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F2F2' } }; };
    const money = '₹#,##0.00';

    // A party that is ready for dispatch exports as one detailed sheet: the
    // business contact block, every enquiry line with its rate, and the party
    // total. This is what the operator hands to the dispatch desk.
    if (party) {
      const group = groups[0];
      const detailed = workbook.addWorksheet('Production Sheet');
      detailed.columns = [
        { key: 'reference', width: 16 }, { key: 'date', width: 13 }, { key: 'time', width: 11 },
        { key: 'size', width: 12 }, { key: 'pipe_class', width: 18 }, { key: 'quantity', width: 11 },
        { key: 'unit', width: 11 }, { key: 'pieces', width: 10 }, { key: 'rate_per_piece', width: 19 },
        { key: 'line_total', width: 19 },
      ];
      const title = detailed.addRow([group.party]);
      detailed.mergeCells('A1:J1');
      title.font = { bold: true, size: 16 };
      title.height = 26;
      const emails = [...new Set(group.orders.map((order) => order.email).filter(Boolean))];
      const locations = [...new Set(group.orders.map((order) => order.delivery_location).filter(Boolean))];
      detailed.addRow([`Mobile: ${group.mobiles.join(', ') || '—'}${emails.length ? `   ·   Email: ${emails.join(', ')}` : ''}`]);
      detailed.mergeCells('A2:J2');
      detailed.addRow([locations.length ? `Delivery location: ${locations.join(' · ')}` : 'Delivery location: —']);
      detailed.mergeCells('A3:J3');
      detailed.addRow([`Approved for dispatch   ·   ${group.order_count} ${group.order_count === 1 ? 'enquiry' : 'enquiries'}   ·   ${group.pieces_total} pcs   ·   ${group.references.join(', ')}`]);
      detailed.mergeCells('A4:J4');
      [2, 3, 4].forEach((row) => { detailed.getRow(row).font = { color: { argb: 'FF44546A' } }; });
      const head = detailed.addRow(['Enquiry', 'Date', 'Time', 'Pipe size', 'Class', 'Quantity', 'Unit', 'Pieces', 'Rate / piece (INR)', 'Line total (INR)']);
      headerStyle(head);
      for (const order of group.orders) {
        const approvedAt = order.updated_at || order.submitted_at ? new Date(order.updated_at || order.submitted_at) : null;
        for (const item of order.items || []) {
          const pieces = item.unit === 'bundles' ? Number(item.quantity) * (Number(item.pieces_per_bundle) || 0) : Number(item.quantity);
          detailed.addRow({
            reference: order.reference, date: approvedAt, time: approvedAt,
            size: item.inches ? `${item.inches}"` : '—', pipe_class: item.pipe_class,
            quantity: Number(item.quantity), unit: item.unit === 'bundles' ? 'Bundles' : 'Pieces',
            pieces, rate_per_piece: item.rate_per_piece, line_total: item.line_total,
          });
        }
      }
      const totalRow = detailed.addRow(['Party total', '', '', '', '', '', '', group.pieces_total, '', group.estimated_total]);
      totalStyle(totalRow);
      detailed.getColumn(2).numFmt = 'dd-mmm-yyyy';
      detailed.getColumn(3).numFmt = 'hh:mm AM/PM';
      detailed.getColumn(9).numFmt = money;
      detailed.getColumn(10).numFmt = money;
      detailed.views = [{ state: 'frozen', ySplit: 5 }];
      const slug = String(group.party).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'party';
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="production-sheet-${slug}-${new Date().toISOString().slice(0, 10)}.xlsx"`);
      await workbook.xlsx.write(res);
      return res.end();
    }

    const summary = workbook.addWorksheet('Party Summary');
    summary.columns = [
      { header: 'Party name', key: 'party', width: 34 },
      { header: 'Mobile', key: 'mobiles', width: 22 },
      { header: 'Enquiries', key: 'order_count', width: 11 },
      { header: 'References', key: 'references', width: 34 },
      { header: 'Total pieces', key: 'pieces_total', width: 14 },
      { header: 'Estimated value (INR)', key: 'estimated_total', width: 22 },
      { header: 'Latest approval', key: 'latest_approval', width: 18 },
    ];
    headerStyle(summary.getRow(1));
    for (const group of groups) summary.addRow({
      party: group.party, mobiles: group.mobiles.join(', '), order_count: group.order_count,
      references: group.references.join(', '), pieces_total: group.pieces_total,
      estimated_total: group.estimated_total, latest_approval: group.latest_approval ? new Date(group.latest_approval) : null,
    });
    summary.getColumn(6).numFmt = money;
    summary.getColumn(7).numFmt = 'dd-mmm-yyyy';
    summary.views = [{ state: 'frozen', ySplit: 1 }];
    summary.autoFilter = { from: 'A1', to: 'G1' };

    // One merged production block per party: quantities across that party's
    // enquiries are added together into a single line per size, class and unit.
    const sheet = workbook.addWorksheet('Production Sheet');
    sheet.columns = [
      { header: 'Party name', key: 'party', width: 34 },
      { header: 'Pipe size', key: 'size', width: 12 },
      { header: 'Class', key: 'pipe_class', width: 18 },
      { header: 'Quantity', key: 'quantity', width: 12 },
      { header: 'Unit', key: 'unit', width: 11 },
      { header: 'Pieces', key: 'pieces', width: 11 },
      { header: 'Estimated value (INR)', key: 'line_total', width: 22 },
    ];
    headerStyle(sheet.getRow(1));
    for (const group of groups) {
      const band = sheet.addRow([`${group.party}  ·  ${group.mobiles.join(', ')}  ·  ${group.order_count} ${group.order_count === 1 ? 'enquiry' : 'enquiries'}  ·  ${group.references.join(', ')}`]);
      sheet.mergeCells(`A${band.number}:G${band.number}`);
      bandStyle(band);
      for (const item of group.items) sheet.addRow({ size: `${item.inches}"`, pipe_class: item.pipe_class, quantity: item.quantity, unit: item.unit === 'pcs' ? 'Pieces' : 'Bundles', pieces: item.pieces, line_total: item.line_total });
      const totalRow = sheet.addRow(['', '', 'Party total', '', '', group.pieces_total, group.estimated_total]);
      totalStyle(totalRow);
    }
    sheet.getColumn(7).numFmt = money;
    sheet.views = [{ state: 'frozen', ySplit: 1 }];

    const lines = workbook.addWorksheet('Enquiry Lines');
    lines.columns = [
      { header: 'Party name', key: 'party', width: 30 },
      { header: 'Reference', key: 'reference', width: 15 },
      { header: 'Approved on', key: 'approved_on', width: 15 },
      { header: 'Delivery location', key: 'delivery_location', width: 38 },
      { header: 'Pipe size', key: 'size', width: 11 },
      { header: 'Class', key: 'pipe_class', width: 18 },
      { header: 'Quantity', key: 'quantity', width: 11 },
      { header: 'Unit', key: 'unit', width: 11 },
      { header: 'Pieces', key: 'pieces', width: 11 },
      { header: 'MRP per piece (INR)', key: 'rate_per_piece', width: 20 },
      { header: 'Line total (INR)', key: 'line_total', width: 18 },
    ];
    headerStyle(lines.getRow(1));
    for (const group of groups) for (const order of group.orders) for (const item of order.items || []) lines.addRow({
      party: group.party, reference: order.reference, approved_on: order.updated_at ? new Date(order.updated_at) : null,
      delivery_location: order.delivery_location, size: `${item.inches}"`, pipe_class: item.pipe_class,
      quantity: Number(item.quantity), unit: item.unit === 'pcs' ? 'Pieces' : 'Bundles',
      pieces: item.unit === 'bundles' ? Number(item.quantity) * (Number(item.pieces_per_bundle) || 0) : Number(item.quantity),
      rate_per_piece: item.rate_per_piece, line_total: item.line_total,
    });
    lines.getColumn(3).numFmt = 'dd-mmm-yyyy';
    lines.getColumn(10).numFmt = money;
    lines.getColumn(11).numFmt = money;
    lines.views = [{ state: 'frozen', ySplit: 1 }];

    const filename = `production-queue-by-party-${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await workbook.xlsx.write(res);
    return res.end();
  } catch (error) { return fail(res, error, 500); }
});

// Dispatching deletes the party's approved-for-dispatch enquiries.
router.post('/production-queue/dispatch', async (req, res) => {
  if (!isAvailable()) return res.status(503).json({ error: 'Supabase is not configured.' });
  try {
    const ids = idList(req.body?.ids);
    if (!ids.length) throw new Error('Choose at least one enquiry.');
    const { data, error } = await supabase.from('customer_pipe_orders').delete()
      .in('id', ids).eq('status', 'ready_for_dispatch').select('id,reference');
    if (error) throw error;
    if (!data?.length) return res.status(409).json({ error: 'These enquiries are not approved for dispatch.' });
    return res.json({ ok: true, dispatched: data.length, references: data.map((row) => row.reference) });
  } catch (error) { return fail(res, error, 500); }
});

router.post('/preview', upload.single('workbook'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose an .xlsx workbook to preview.' });
  try {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(req.file.buffer);
    const sheet = workbook.worksheets.find((s) => /order\s*schedule/i.test(String(s.getCell('A1').value || ''))) || workbook.worksheets.find((s) => /particular/i.test(heading(s, 4, 1)));
    if (!sheet) return res.status(400).json({ error: 'Could not find an Order Schedule sheet with a PARTICULAR header on row 4.' });
    const dateText = [sheet.getCell('A2').value, sheet.getCell('B2').value].map((v) => String(v || '')).join(' ');
    const dateMatch = dateText.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
    const sourceDate = dateMatch ? `${dateMatch[3]}-${dateMatch[2].padStart(2,'0')}-${dateMatch[1].padStart(2,'0')}` : null;
    const sections = new Map(); let currentSection = '';
    for (let col = 1; col <= 30; col++) { const group = heading(sheet, 3, col); if (group) currentSection = group; sections.set(col, currentSection); }
    const locations = [];
    for (let col = 7; col <= 15; col++) { const name = heading(sheet, 4, col); if (name) locations.push({ name: `${sections.get(col)} / ${name}`, source_name: name, column: col, section: sections.get(col) || null, status: 'allocated' }); }
    for (let col = 17; col <= 28; col++) { const name = heading(sheet, 4, col); if (name) locations.push({ name: `${sections.get(col)} / ${name}`, source_name: name, column: col, section: sections.get(col) || null, status: 'pending' }); }
    const rows = [];
    for (let row = 6; row <= 72; row++) {
      const nameValue = scalar(sheet.getRow(row).getCell(1));
      const name = String(nameValue.value || '').trim();
      if (!name) continue;
      const errors = [];
      if (nameValue.error) errors.push(`Product name: ${nameValue.error}`);
      const opening = asQty(sheet, row, 2, errors), received = asQty(sheet, row, 3, errors), dispatched = asQty(sheet, row, 4, errors);
      const formulaClosing = scalar(sheet.getRow(row).getCell(5));
      const calculatedClosing = Math.round((opening + received - dispatched) * 1000) / 1000;
      if (formulaClosing.error) errors.push(`CLOSING formula: ${formulaClosing.error}; preview uses OB + received - dispatched (${calculatedClosing}).`);
      const declaredClosing = formulaClosing.value === null ? calculatedClosing : Number(formulaClosing.value);
      if (Number.isFinite(declaredClosing) && declaredClosing !== calculatedClosing) errors.push(`CLOSING differs from calculated value (${declaredClosing} vs ${calculatedClosing}).`);
      if (dispatched > opening + received) errors.push('Dispatched quantity exceeds opening plus received quantity.');
      const locationValues = locations.map((loc) => ({ name: loc.name, source_name: loc.source_name, status: loc.status, quantity: asQty(sheet, row, loc.column, errors), section: loc.section })).filter((x) => x.quantity > 0);
      const currentAllocated = locationValues.filter((a) => a.status === 'allocated').reduce((sum,a)=>sum+a.quantity,0);
      const pendingAllocated = locationValues.filter((a) => a.status === 'pending').reduce((sum,a)=>sum+a.quantity,0);
      if (currentAllocated > calculatedClosing) errors.push(`Today planning allocations (${currentAllocated}) exceed calculated closing stock (${calculatedClosing}).`);
      if (pendingAllocated > calculatedClosing - currentAllocated) errors.push(`After stock pending allocations (${pendingAllocated}) exceed running stock (${calculatedClosing-currentAllocated}).`);
      const today = scalar(sheet.getRow(row).getCell(16));
      const tamilTotal = scalar(sheet.getRow(row).getCell(30));
      if (today.error) errors.push(`TODAY: ${today.error}`);
      if (tamilTotal.error) errors.push(`Tamil nadu total: ${tamilTotal.error}; unresolved workbook formula excluded.`);
      const allocationsValid = currentAllocated <= calculatedClosing && pendingAllocated <= calculatedClosing-currentAllocated;
      rows.push({ source_row: row, product_code: productCode(name, row), product_name: name, category: 'Uncategorized', size: (name.match(/^\s*([\d.]+\s*(?:mm|inch|in|"|mtr|meter|m))/i) || [])[1] || '', opening, received, dispatched, closing: calculatedClosing, running: Math.round((calculatedClosing-currentAllocated)*1000)/1000, transaction_date: sourceDate ? `${sourceDate}T00:00:00Z` : null, allocation_date: sourceDate, allocations: locationValues.filter((a)=>a.status==='allocated'), pending_allocations: locationValues.filter((a)=>a.status==='pending'), allocations_valid: allocationsValid, errors, valid: !errors.some((e) => /invalid quantity|negative|Dispatched quantity exceeds|Product name/i.test(e)) });
    }
    const hash = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
    const unnamedColumns = [];
    for (const col of [...Array.from({length:9},(_,i)=>i+7), ...Array.from({length:12},(_,i)=>i+17)]) if (!heading(sheet, 4, col) && sheet.getColumn(col).values.slice(6, 73).some((v) => v !== null && v !== undefined && v !== '')) unnamedColumns.push(sheet.getColumn(col).letter);
    return res.json({ source_name: req.file.originalname, import_key: hash, sheet_name: sheet.name, rows, locations: locations.map((x) => ({ name: x.name, section: x.section })), ignored_unnamed_columns: unnamedColumns, valid_count: rows.filter((r) => r.valid).length, flagged_count: rows.filter((r) => r.errors.length).length, formula_note: 'Formula cached values and #REF! cells are never imported as quantities. Closing stock is recalculated from OB + received − dispatched; unresolved location and Tamil Nadu totals are flagged.' });
  } catch (error) { return fail(res, new Error(`Workbook could not be read: ${error.message}`)); }
});

router.post('/import', async (req, res) => {
  const { import_key, source_name, rows, confirmed } = req.body || {};
  if (!confirmed) return res.status(400).json({ error: 'Confirm the workbook preview before importing.' });
  if (!/^[a-f0-9]{64}$/.test(String(import_key || '')) || !Array.isArray(rows) || !rows.length) return res.status(400).json({ error: 'Invalid workbook import payload.' });
  try {
    const owner = req.user.id;
    const old = await db(supabase.from('stock_imports').select('id').eq('owner_id', owner).eq('import_key', import_key).maybeSingle());
    if (old) return res.status(409).json({ error: 'This exact workbook was already imported.' });
    const validRows = rows.filter((r) => r.valid && !r.errors?.some((e) => /invalid quantity|Dispatched quantity exceeds|Product name/i.test(e)));
    if (!validRows.length) return res.status(400).json({ error: 'There are no valid rows to import.' });
    const importRecord = await db(supabase.from('stock_imports').insert({ owner_id: owner, import_key, source_name: String(source_name || 'workbook').slice(0, 240), row_count: validRows.length, imported_by: req.user.email || null }).select().single());
    const importedRows = new Set(validRows.map((r) => r.source_row));
    await db(supabase.from('stock_import_rows').insert(rows.map((r) => ({ import_id: importRecord.id, source_row: r.source_row, product_name: r.product_name, source_data: r, validation_errors: r.errors || [], imported: importedRows.has(r.source_row) }))));
    const locationMap = new Map();
    const allAllocations = validRows.flatMap((r) => [...(r.allocations || []), ...(r.pending_allocations || [])]);
    for (const location of [...new Map(allAllocations.map((a) => [a.name, a])).values()]) {
      const existing = await db(supabase.from('stock_locations').upsert({ owner_id: owner, location_name: location.source_name || location.name, location_type: location.section || 'unclassified' }, { onConflict: 'owner_id,location_name,location_type' }).select().single());
      locationMap.set(location.name, existing.id);
    }
    let imported = 0;
    for (const row of validRows) {
      const product = await db(supabase.from('stock_products').upsert({ owner_id: owner, product_code: row.product_code, product_name: row.product_name, category: row.category || 'Uncategorized', size: row.size || '', unit: 'pcs' }, { onConflict: 'owner_id,product_code' }).select().single());
      const ts = [];
      if (Number(row.opening) > 0) ts.push({ owner_id: owner, product_id: product.id, transaction_type: 'opening_stock', quantity: num(row.opening), transaction_date: row.transaction_date || new Date().toISOString(), reference_number: import_key.slice(0, 16), remarks: `Imported from ${source_name || 'workbook'}; source row ${row.source_row}`, created_by: req.user.email || null });
      if (Number(row.received) > 0) ts.push({ owner_id: owner, product_id: product.id, transaction_type: 'received', quantity: num(row.received), transaction_date: row.transaction_date || new Date().toISOString(), reference_number: import_key.slice(0, 16), remarks: `Imported from ${source_name || 'workbook'}; source row ${row.source_row}`, created_by: req.user.email || null });
      if (Number(row.dispatched) > 0) ts.push({ owner_id: owner, product_id: product.id, transaction_type: 'dispatch', quantity: num(row.dispatched), transaction_date: row.transaction_date || new Date().toISOString(), reference_number: import_key.slice(0, 16), remarks: `Imported from ${source_name || 'workbook'}; source row ${row.source_row}`, created_by: req.user.email || null });
      if (ts.length) await db(supabase.from('stock_transactions').insert(ts));
      if (row.allocations_valid !== false) {
        for (const a of row.allocations || []) if (Number(a.quantity) > 0) await db(supabase.from('stock_allocations').upsert({ owner_id: owner, product_id: product.id, location_id: locationMap.get(a.name), allocated_quantity: num(a.quantity), allocation_date: row.allocation_date || new Date().toISOString().slice(0,10), status: 'allocated', created_by: req.user.email || null }, { onConflict: 'owner_id,product_id,location_id,allocation_date' }));
        for (const a of row.pending_allocations || []) if (Number(a.quantity) > 0) await db(supabase.from('stock_allocations').upsert({ owner_id: owner, product_id: product.id, location_id: locationMap.get(a.name), allocated_quantity: num(a.quantity), allocation_date: row.allocation_date || new Date().toISOString().slice(0,10), status: 'pending', created_by: req.user.email || null }, { onConflict: 'owner_id,product_id,location_id,allocation_date' }));
      }
      imported++;
    }
    const skippedAllocations = validRows.filter((r) => r.allocations_valid === false).length;
    return res.json({ imported, skipped: rows.length - imported, skipped_allocations: skippedAllocations, warning: `Rows with invalid core quantities were skipped; ${skippedAllocations} product(s) were imported without allocation values because their allocation totals exceed stock. Formula errors remain in the preview audit and were not imported.` });
  } catch (error) { return fail(res, error, error.code === '23505' ? 409 : 500); }
});

router.post('/transactions', async (req, res) => {
  try {
    const owner = req.user.id, { product_id, transaction_type, quantity, reference_number, remarks, transaction_date, location } = req.body || {};
    const qty = num(quantity);
    if (!product_id || !['production','received','dispatch','adjustment'].includes(transaction_type) || qty <= 0 || !String(location || '').trim()) throw new Error('Choose an existing product, movement type and location, then enter a positive quantity.');
    const movementLocation = await db(supabase.from('stock_locations').upsert({ owner_id: owner, location_name: String(location).trim(), location_type: 'unclassified' }, { onConflict: 'owner_id,location_name,location_type' }).select().single());
    const sourceId = transaction_type === 'dispatch' ? movementLocation.id : null;
    const destinationId = transaction_type === 'dispatch' ? null : movementLocation.id;
    const row = await db(supabase.rpc('stock_record_transaction', { p_owner_id: owner, p_product_id: product_id, p_transaction_type: transaction_type, p_quantity: qty, p_reference_number: reference_number || null, p_remarks: remarks || null, p_transaction_date: transaction_date || new Date().toISOString(), p_created_by: req.user.email || null, p_source_location_id: sourceId, p_destination_location_id: destinationId }));
    return res.status(201).json(row);
  } catch (error) { return fail(res, error, 400); }
});

router.post('/allocations', async (req, res) => {
  try {
    const owner = req.user.id, { product_id, location_name, quantity, allocation_date } = req.body || {}, qty = num(quantity);
    if (!product_id || !String(location_name || '').trim() || qty <= 0) throw new Error('Choose a product and location, and enter a positive quantity.');
    const location = await db(supabase.from('stock_locations').upsert({ owner_id: owner, location_name: String(location_name).trim(), location_type: 'unclassified' }, { onConflict: 'owner_id,location_name,location_type' }).select().single());
    const allocation = await db(supabase.rpc('stock_set_allocation', { p_owner_id: owner, p_product_id: product_id, p_location_id: location.id, p_quantity: qty, p_allocation_date: allocation_date || new Date().toISOString().slice(0, 10), p_created_by: req.user.email || null }));
    return res.status(201).json(allocation);
  } catch (error) { return fail(res, error, 400); }
});

router.patch('/products/:id', async (req, res) => {
  try {
    const owner = req.user.id, { product_name, minimum_stock, unit } = req.body || {};
    if (!String(product_name || '').trim()) throw new Error('Product name is required.');
    const name = String(product_name).trim().slice(0,240);
    const duplicate = await db(supabase.from('stock_products').select('id').eq('owner_id', owner).eq('product_name', name).neq('id', req.params.id).maybeSingle());
    if (duplicate) return res.status(409).json({ error: 'That workbook product name is already in inventory.' });
    const updated = await db(supabase.from('stock_products').update({ product_name: name, minimum_stock: num(minimum_stock ?? 0, 'Minimum stock'), unit: String(unit || 'pcs').trim().slice(0,24), updated_at: new Date().toISOString() }).eq('id', req.params.id).eq('owner_id', owner).select().single());
    return res.json(updated);
  } catch (error) { return fail(res, error, 400); }
});

router.post('/products', async (req, res) => {
  try {
    const owner = req.user.id, { product_name, minimum_stock, unit } = req.body || {};
    if (!String(product_name || '').trim()) throw new Error('Choose a pipe product name from the workbook list.');
    const name = String(product_name).trim().slice(0,240);
    const duplicate = await db(supabase.from('stock_products').select('id').eq('owner_id', owner).eq('product_name', name).maybeSingle());
    if (duplicate) return res.status(409).json({ error: 'That workbook product name is already in inventory.' });
    const product_code = `CAT-${crypto.createHash('sha256').update(name.toLocaleLowerCase()).digest('hex').slice(0,20).toUpperCase()}`;
    const product = await db(supabase.from('stock_products').insert({ owner_id: owner, product_code, product_name: name, category: 'Uncategorized', size: '', minimum_stock: num(minimum_stock ?? 0, 'Minimum stock'), unit: String(unit || 'pcs').trim().slice(0,24) }).select().single());
    return res.status(201).json(product);
  } catch (error) { return fail(res, error, error.code === '23505' ? 409 : 400); }
});

router.delete('/products/:id', async (req, res) => {
  try {
    const owner = req.user.id;
    const [tx, allocations] = await Promise.all([
      db(supabase.from('stock_transactions').select('id').eq('owner_id', owner).eq('product_id', req.params.id).limit(1)),
      db(supabase.from('stock_allocations').select('id').eq('owner_id', owner).eq('product_id', req.params.id).limit(1)),
    ]);
    if (tx.length || allocations.length) return res.status(409).json({ error: 'This product has stock history. Keep it for audit purposes and set its minimum stock to zero instead.' });
    await db(supabase.from('stock_products').delete().eq('owner_id', owner).eq('id', req.params.id));
    return res.status(204).end();
  } catch (error) { return fail(res, error, 400); }
});

router.get('/export', async (req, res) => {
  try {
    const owner = req.user.id;
    const [products, tx, locations, allocations] = await Promise.all([
      readAll('stock_products', owner, '*', 'product_name'),
      readAll('stock_transactions', owner, '*', 'transaction_date'),
      readAll('stock_locations', owner, '*', 'location_name'),
      readAll('stock_allocations', owner, '*', 'created_at'),
    ]);
    const wb = new ExcelJS.Workbook();
    const inventory = wb.addWorksheet('Stock Report'); inventory.columns = ['Product Code','Product Name','Category','Size','Opening Balance','Received','Dispatched','Closing Stock','Allocated','Pending Allocations','Available Stock','Status'].map((header) => ({ header, key: header, width: 20 }));
    for (const p of products) {
      let opening=0, received=0, dispatched=0, adjustment=0;
      for (const t of tx.filter((x) => x.product_id === p.id)) { const q=Number(t.quantity); if(t.transaction_type==='opening_stock') opening+=q; else if(['production','received'].includes(t.transaction_type)) received+=q; else if(t.transaction_type==='dispatch') dispatched+=q; else if(t.transaction_type==='adjustment') adjustment+=q; }
      const allocated=allocations.filter((a)=>a.product_id===p.id&&a.status==='allocated').reduce((s,a)=>s+Number(a.allocated_quantity),0), pending=allocations.filter((a)=>a.product_id===p.id&&a.status==='pending').reduce((s,a)=>s+Number(a.allocated_quantity),0), closing=opening+received+adjustment-dispatched, available=closing-allocated-pending;
      inventory.addRow({ 'Product Code':p.product_code,'Product Name':p.product_name,Category:p.category,Size:p.size,'Opening Balance':opening,Received:received,Dispatched:dispatched,'Closing Stock':closing,Allocated:allocated,'Pending Allocations':pending,'Available Stock':available,Status:available<=0?'Out of Stock':available<=Number(p.minimum_stock)?'Low Stock':'In Stock' });
    }
    const history=wb.addWorksheet('Transactions'); history.columns=['Date','Product ID','Type','Quantity','Reference','Remarks'].map((header)=>({header,key:header,width:24})); for(const t of tx) history.addRow({Date:t.transaction_date,'Product ID':t.product_id,Type:t.transaction_type,Quantity:Number(t.quantity),Reference:t.reference_number,Remarks:t.remarks});
    const locSheet=wb.addWorksheet('Location Allocations'); locSheet.columns=['Location','Product ID','Allocated Quantity','Status','Date'].map((header)=>({header,key:header,width:24})); for(const a of allocations) locSheet.addRow({Location:locations.find((l)=>l.id===a.location_id)?.location_name,'Product ID':a.product_id,'Allocated Quantity':Number(a.allocated_quantity),Status:a.status,Date:a.allocation_date});
    const productSheet=wb.addWorksheet('Product-wise Stock'); productSheet.columns=inventory.columns.map((c)=>({...c})); inventory.eachRow((row,index)=>{if(index>1) productSheet.addRow(row.values.slice(1));});
    const dispatch=wb.addWorksheet('Daily Dispatch'); dispatch.columns=['Date','Product','Quantity','Reference','Remarks'].map((header)=>({header,key:header,width:24})); for(const t of tx.filter((x)=>x.transaction_type==='dispatch')) dispatch.addRow({Date:t.transaction_date,Product:products.find((p)=>p.id===t.product_id)?.product_name,Quantity:Number(t.quantity),Reference:t.reference_number,Remarks:t.remarks});
    const production=wb.addWorksheet('Production'); production.columns=['Date','Product','Quantity','Reference','Remarks'].map((header)=>({header,key:header,width:24})); for(const t of tx.filter((x)=>['production','received'].includes(x.transaction_type))) production.addRow({Date:t.transaction_date,Product:products.find((p)=>p.id===t.product_id)?.product_name,Quantity:Number(t.quantity),Reference:t.reference_number,Remarks:t.remarks});
    const low=wb.addWorksheet('Low Stock'); low.columns=inventory.columns.map((c)=>({...c})); inventory.eachRow((row,index)=>{if(index>1&&['Low Stock','Out of Stock'].includes(row.getCell(12).value))low.addRow(row.values.slice(1));});
    res.set('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); res.set('Content-Disposition','attachment; filename="stock-report.xlsx"'); await wb.xlsx.write(res); res.end();
  } catch (error) { return fail(res, error, 500); }
});

module.exports = router;
