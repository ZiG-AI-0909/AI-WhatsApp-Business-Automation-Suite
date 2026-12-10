'use strict';

// MRP per 3 m pipe and pieces per bundle, transcribed from the price list
// supplied with the customer order-form request (04 Dec 2026).
const PRICE = {
  '1.00': { 'V4': [259, 25], 'Eco': [316, 25], 'Deluxe': [380, 25], 'Super Deluxe': [512, 25], 'Gold': [625, 25] },
  '1.25': { 'V4': [362, 25], 'Eco': [433, 25], 'Deluxe': [492, 25], 'Super Deluxe': [649, 20], 'Gold': [834, 20], 'Super Heavy': [1013, 15] },
  '1.50': { 'Eco': [601, 25], 'Deluxe': [626, 25], 'Super Deluxe': [786, 15], 'Gold': [935, 15], 'Super Heavy': [1172, 15] },
  '2.00': { 'Eco': [668, 15], 'Deluxe': [774, 15], 'Deluxe Plus': [868, 15], 'Super Deluxe': [979, 15], 'Gold': [1239, 10], 'Super Heavy': [1546, 10] },
  '2.50': { 'Deluxe': [1008, 10], 'Super Deluxe': [1304, 10], 'Ultra Deluxe': [1574, 10], 'Gold': [1837, 10], 'Super Heavy': [2535, 6] },
  '3.00': { 'Deluxe': [1387, 5], 'Super Deluxe': [1814, 5], 'Gold': [2498, 5], 'Super Heavy': [3344, 5] },
  '4.00': { 'Deluxe': [2096, 5], 'Super Deluxe': [2695, 5], 'Gold': [4251, 3], 'Super Heavy': [5389, 3] },
};

function priceItem(item) {
  const entry = PRICE[String(item.inches)]?.[String(item.pipe_class)];
  const quantity = Number(item.quantity) || 0;
  // Keep any price captured with the enquiry when the current list has no
  // matching size/class, instead of blanking the amount on the production sheet.
  if (!entry) return { ...item, rate_per_piece: item.rate_per_piece ?? null, pieces_per_bundle: item.pieces_per_bundle ?? null, line_total: item.line_total ?? null };
  const [rate_per_piece, pieces_per_bundle] = entry;
  const line_total = Math.round(quantity * rate_per_piece * (item.unit === 'bundles' ? pieces_per_bundle : 1) * 100) / 100;
  return { ...item, rate_per_piece, pieces_per_bundle, line_total };
}

function priceOrder(order) {
  const items = (order.items || []).map(priceItem);
  const total = items.some((item) => item.line_total === null) ? null : Math.round(items.reduce((sum, item) => sum + item.line_total, 0) * 100) / 100;
  return { ...order, items, estimated_total: total };
}

module.exports = { PRICE, priceItem, priceOrder };
