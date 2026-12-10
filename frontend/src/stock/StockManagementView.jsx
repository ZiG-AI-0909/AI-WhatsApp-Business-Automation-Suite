import { useEffect, useMemo, useState } from 'react'
import { apiFetch, apiFetchRaw } from '../api.js'
import Icon from '../components/Icon.jsx'
import Badge from '../components/Badge.jsx'
import { downloadResponse } from '../utils/download.js'
import { movementPayload, productPayload } from './stockFormPayloads.js'
import SearchableProductSelect from './SearchableProductSelect.jsx'
import { PIPE_PRODUCT_NAMES } from './pipeProductNames.js'
import './stock.css'

const qty = (value) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }).format(Number(value || 0))
const dateLabel = (value) => value ? new Date(value).toLocaleDateString('en-IN') : '—'
const money = (value) => value == null ? '—' : `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Number(value))}`
const humanType = (value) => ({ opening_stock: 'Opening stock', production: 'Production', received: 'Received', dispatch: 'Dispatch', adjustment: 'Adjustment', transfer: 'Transfer', allocation: 'Allocation' }[value] || value)
const locationLabel = (location) => `${location.location_type && location.location_type !== 'unclassified' ? `${location.location_type} / ` : ''}${location.location_name}`
const EMPTY_PRODUCTS = []

function productionGroupRows(group, { ready, busy, onApprove, onDispatch }) {
  const locations = group.orders.map((o) => o.delivery_location).filter((value, index, all) => all.indexOf(value) === index)
  return [
    <tr className="production-party-row" key={`party-${group.party}`}>
      <td colSpan={5}>
        <strong>{group.party}</strong>
        <span>{group.mobiles.join(', ')}{locations.length ? ` · ${locations.join(' · ')}` : ''} · {ready ? 'approved for dispatch' : 'approved'} {dateLabel(group.latest_approval)}</span>
        <Badge tone="success" dot>{group.order_count === 1 ? '1 enquiry' : `${group.order_count} enquiries merged`}</Badge>
        {ready
          ? <button className="production-dispatch-btn" onClick={() => onDispatch(group)} disabled={busy}>Dispatched</button>
          : <button className="production-approve-btn" onClick={() => onApprove(group)} disabled={busy}>Approve for dispatch</button>}
      </td>
    </tr>,
    ...group.items.map((item) => (
      <tr key={`${group.party}-${item.key}`}>
        <td/>
        <td>{item.inches}″ · {item.pipe_class}</td>
        <td><strong>{qty(item.quantity)}</strong> {item.unit === 'pcs' ? 'pcs' : 'bundles'}</td>
        <td>{qty(item.pieces)} pcs</td>
        <td>{money(item.line_total)}</td>
      </tr>
    )),
    <tr className="production-party-total" key={`total-${group.party}`}>
      <td/><td>Party total</td><td/><td>{qty(group.pieces_total)} pcs</td><td>{money(group.estimated_total)}</td>
    </tr>,
    <tr className="production-party-refs" key={`refs-${group.party}`}>
      <td colSpan={5}><span>References</span>{group.orders.map((o) => <span className="production-ref" key={o.id}>{o.reference}</span>)}</td>
    </tr>,
  ]
}

export default function StockManagementView() {
  const [data, setData] = useState({ products: [], locations: [], transactions: [], allocations: [] })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [location, setLocation] = useState('')
  const [date, setDate] = useState('')
  const [page, setPage] = useState(1)
  const [tab, setTab] = useState('inventory')
  const [dialog, setDialog] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState(null)
  const [file, setFile] = useState(null)
  const [selectedProduct, setSelectedProduct] = useState(null)
  const [movementProductId, setMovementProductId] = useState('')
  const [productName, setProductName] = useState('')
  const [productionGroups, setProductionGroups] = useState([])
  const [readyGroups, setReadyGroups] = useState([])
  const shareOrderForm = async () => {
    const url = `${window.location.origin}/customer-pipe-order`
    try { await navigator.clipboard.writeText(url); setNotice('Customer pipe order form link copied.') }
    catch { window.prompt('Copy this customer pipe order form link:', url) }
  }

  const refresh = async () => {
    setLoading(true); setError('')
    try { setData(await apiFetch('/stock')) } catch (e) { setError(e.message || 'Could not load stock data.') } finally { setLoading(false) }
  }
  useEffect(() => {
    let active = true
    Promise.all([apiFetch('/stock'), apiFetch('/stock/production-queue')])
      .then(([stock, queue]) => { if (active) { setData(stock); setProductionGroups(queue.groups || []); setReadyGroups(queue.readyGroups || []) } })
      .catch((e) => { if (active) setError(e.message || 'Could not load production data.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const productionOrderCount = [...productionGroups, ...readyGroups].reduce((sum, group) => sum + group.order_count, 0)
  const products = data.products || EMPTY_PRODUCTS
  const productNameOptions = useMemo(() => [...new Set([...PIPE_PRODUCT_NAMES, ...products.map((p) => p.product_name)])].map((name) => ({ value: name, label: name })), [products])
  const movementProductOptions = useMemo(() => products.map((p) => ({ value: p.id, label: p.product_name })), [products])
  const filtered = useMemo(() => products.filter((p) => {
    const text = p.product_name.toLowerCase()
    const matchingLocation = !location || data.allocations.some((a) => a.product_id === p.id && locationLabel(data.locations.find((l) => l.id === a.location_id) || { location_name: '' }) === location)
    return text.includes(query.toLowerCase()) && (!status || p.status === status) && matchingLocation
  }), [products, query, status, location, data.allocations, data.locations])
  const pageSize = 50
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pageCount)
  const visibleProducts = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const kpis = [
    ['Total Opening Stock', qty(products.reduce((s, p) => s + p.opening_balance, 0)), 'Opening balance'],
    ['Received / Production', qty(products.reduce((s, p) => s + p.received, 0)), 'Recorded receipts'],
    ['Total Dispatched', qty(products.reduce((s, p) => s + p.dispatched, 0)), 'Recorded dispatches'],
    ['Available Closing Stock', qty(products.reduce((s, p) => s + p.available_stock, 0)), 'After active allocations'],
    ['Total Products', qty(products.length), 'Inventory items'],
    ['Low Stock Products', qty(products.filter((p) => p.status !== 'In Stock').length), 'Low or out of stock'],
  ]
  const request = async (path, body, method = 'POST') => apiFetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const exportReport = async () => {
    try { const response = await apiFetchRaw('/stock/export'); if (!response.ok) throw new Error('Export failed.'); const blob = await response.blob(); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'stock-report.xlsx'; a.click(); URL.revokeObjectURL(url) } catch (e) { setError(e.message) }
  }
  const previewFile = async (event) => {
    event.preventDefault(); if (!file) return
    setBusy(true); setError('')
    try { const form = new FormData(); form.append('workbook', file); const response = await apiFetch('/stock/preview', { method: 'POST', body: form }); setPreview(response) } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const confirmImport = async () => {
    if (!preview) return
    setBusy(true)
    try { const result = await request('/stock/import', { ...preview, rows: preview.rows, confirmed: true }); setNotice(`Imported ${result.imported} products. ${result.warning || ''}`); setPreview(null); setFile(null); setDialog(''); await refresh() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const submitTransaction = async (event) => {
    event.preventDefault(); const form = new FormData(event.currentTarget); let payload
    try { payload = movementPayload(Object.fromEntries(form), movementProductId) } catch (e) { setError(e.message); return }
    setBusy(true)
    try { await request('/stock/transactions', payload); setDialog(''); setMovementProductId(''); setNotice('Stock movement recorded.'); await refresh() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const submitAllocation = async (event) => {
    event.preventDefault(); const form = new FormData(event.currentTarget); setBusy(true)
    try { await request('/stock/allocations', Object.fromEntries(form)); setDialog(''); setNotice('Location allocation saved.'); await refresh() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const submitProduct = async (event) => {
    event.preventDefault(); const form = new FormData(event.currentTarget); let payload
    try { payload = productPayload({ ...Object.fromEntries(form.entries()), product_name: productName }) } catch (e) { setError(e.message); return }
    setBusy(true)
    try { await request(dialog === 'edit' ? `/stock/products/${selectedProduct.id}` : '/stock/products', payload, dialog === 'edit' ? 'PATCH' : 'POST'); setDialog(''); setNotice('Product saved.'); await refresh() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const loadProductionQueue = async () => {
    const queue = await apiFetch('/stock/production-queue')
    setProductionGroups(queue.groups || [])
    setReadyGroups(queue.readyGroups || [])
  }
  const approveForDispatch = async (group) => {
    setBusy(true); setError(''); setNotice('')
    try {
      await request('/stock/production-queue/approve-dispatch', { ids: group.orders.map((order) => order.id) })
      await loadProductionQueue()
      setNotice(`${group.party} approved for dispatch.`)
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const dispatchReadyGroup = async (group) => {
    if (!window.confirm(`Mark ${group.party} as dispatched? ${group.order_count === 1 ? 'This enquiry' : `These ${group.order_count} enquiries`} will be deleted from the dispatch list.`)) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('/stock/production-queue/dispatch', { ids: group.orders.map((order) => order.id) })
      await loadProductionQueue()
      setNotice(`${group.party} marked as dispatched. ${result.dispatched === 1 ? '1 enquiry' : `${result.dispatched} enquiries`} removed.`)
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const exportProductionQueue = async () => {
    setError('')
    try { await downloadResponse(await apiFetchRaw('/stock/production-queue/export'), 'production-queue-by-party.xlsx') } catch (e) { setError(e.message || 'Could not export the production queue.') }
  }
  const deleteProduct = async (product = selectedProduct) => {
    if (!product || !window.confirm(`Delete ${product.product_name}? This is only available when the product has no stock history.`)) return
    try { await apiFetch(`/stock/products/${product.id}`, { method: 'DELETE' }); setDialog(''); setNotice('Product deleted.'); await refresh() } catch (e) { setError(e.message) }
  }

  return <div className="stock-page">
    <div className="stock-heading"><div><p className="stock-kicker">PRODUCTION OPERATIONS</p><h2>Production Management</h2><p className="muted-copy">Run the production queue, then track product balances, dispatches and location allocations.</p></div><div className="stock-actions"><button className="secondary-btn" onClick={shareOrderForm}><Icon name="link" size={17}/> Share pipe order form</button><button className="secondary-btn" onClick={() => { setDialog('import'); setPreview(null) }}><Icon name="upload" size={17}/> Import Excel</button><button className="secondary-btn" onClick={exportReport}><Icon name="download" size={17}/> Export</button><button className="secondary-btn" onClick={() => { setSelectedProduct(null); setProductName(''); setDialog('product') }}><Icon name="plus" size={17}/> Add product</button><button className="primary-btn" onClick={() => { setMovementProductId(''); setDialog('transaction') }}><Icon name="plus" size={17}/> Record movement</button><button className="icon-btn" aria-label="Refresh stock" onClick={refresh}><Icon name="refresh"/></button></div></div>
    {error && <div className="notice error" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
    {notice && <div className="notice success" role="status">{notice}<button onClick={() => setNotice('')}>Dismiss</button></div>}
    <div className="stock-kpis">{kpis.map(([label, value, note], i) => <article className={`stock-kpi stock-kpi-${i}`} key={label}><span>{label}</span><strong>{value}</strong><small>{note}</small></article>)}</div>
    <div className="stock-color-legend" aria-label="Workbook color key"><span><i className="legend-opening"/>Opening</span><span><i className="legend-planning"/>Received / planning</span><span><i className="legend-dispatch"/>Dispatched</span><span><i className="legend-closing"/>Closing stock</span><span><i className="legend-running"/>Running stock</span><span><i className="legend-total"/>Totals</span></div>
    <section className="stock-panel">
      <div className="stock-tabs" role="tablist"><button className={tab === 'production' ? 'selected' : ''} onClick={() => setTab('production')}>Production queue{productionOrderCount ? ` (${productionOrderCount})` : ''}</button><button className={tab === 'inventory' ? 'selected' : ''} onClick={() => setTab('inventory')}>Product inventory</button><button className={tab === 'locations' ? 'selected' : ''} onClick={() => setTab('locations')}>Location allocations</button><button className={tab === 'transactions' ? 'selected' : ''} onClick={() => setTab('transactions')}>Movement history</button></div>
      {tab === 'production' && <>
        <div className="stock-subhead">
          <div>
            <h3>Enquiries approved for production</h3>
            <p className="muted-copy">Enquiries from the same party are merged into one production block. Quantities are added together per pipe size and class across all of that party’s enquiries.</p>
          </div>
          <button className="secondary-btn" onClick={exportProductionQueue} disabled={!productionGroups.length && !readyGroups.length}><Icon name="download" size={17}/> Export party-wise Excel</button>
        </div>
        <div className="stock-table-wrap">
          {!productionGroups.length
            ? <div className="stock-empty"><strong>No enquiries waiting for production</strong><p>Approve an enquiry on the Orders page and it will appear here, grouped by party name.</p></div>
            : <table className="stock-table production-table">
              <thead><tr><th>Party</th><th>Pipe item</th><th>Quantity</th><th>Pieces</th><th>Estimated value</th></tr></thead>
              <tbody>{productionGroups.map((group) => productionGroupRows(group, { ready: false, busy, onApprove: approveForDispatch, onDispatch: dispatchReadyGroup }))}</tbody>
            </table>}
        </div>
        {readyGroups.length > 0 && <section className="production-ready-section">
          <div className="stock-subhead">
            <div>
              <h3>Approved for dispatch</h3>
              <p className="muted-copy">These parties are produced and waiting to leave. Clicking Dispatched deletes the enquiries from this list.</p>
            </div>
          </div>
          <div className="stock-table-wrap">
            <table className="stock-table production-table production-ready-table">
              <thead><tr><th>Party</th><th>Pipe item</th><th>Quantity</th><th>Pieces</th><th>Estimated value</th></tr></thead>
              <tbody>{readyGroups.map((group) => productionGroupRows(group, { ready: true, busy, onApprove: approveForDispatch, onDispatch: dispatchReadyGroup }))}</tbody>
            </table>
          </div>
        </section>}
      </>}
      {tab === 'inventory' && <><div className="stock-filterbar"><label className="stock-search"><Icon name="search" size={17}/><input aria-label="Search products" placeholder="Search pipe products" value={query} onChange={(e) => setQuery(e.target.value)}/></label><select aria-label="Filter stock status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All stock statuses</option>{['In Stock','Low Stock','Out of Stock'].map((x) => <option key={x}>{x}</option>)}</select><select aria-label="Filter location" value={location} onChange={(e) => setLocation(e.target.value)}><option value="">All locations</option>{data.locations.map((x) => <option key={x.id}>{locationLabel(x)}</option>)}</select><input aria-label="Filter movement date" type="date" value={date} onChange={(e) => setDate(e.target.value)}/></div>
      <div className="stock-table-wrap">{loading ? <p className="muted-copy stock-empty">Loading stock…</p> : !filtered.length ? <div className="stock-empty"><strong>No stock products yet</strong><p>Import the Order Schedule workbook to create inventory records, or add a product to begin recording stock.</p><button className="primary-btn" onClick={() => { setSelectedProduct(null); setProductName(''); setDialog('product') }}>Add product</button></div> : <table className="stock-table stock-inventory-table"><thead><tr><th>Product name</th><th>Opening</th><th>Received</th><th>Dispatched</th><th>Closing</th><th>Running</th><th>Available</th><th>Status</th><th>Actions</th></tr></thead><tbody>{visibleProducts.map((p) => <tr key={p.id}><td><strong>{p.product_name}</strong></td><td>{qty(p.opening_balance)}</td><td>{qty(p.received)}</td><td>{qty(p.dispatched)}</td><td><strong>{qty(p.closing_stock)}</strong></td><td>{qty(p.running_stock)}</td><td><strong>{qty(p.available_stock)}</strong></td><td><Badge tone={p.status === 'In Stock' ? 'success' : p.status === 'Low Stock' ? 'warning' : 'danger'} dot>{p.status}</Badge></td><td><div className="stock-row-actions"><button onClick={() => { setSelectedProduct(p); setDialog('details') }}>View</button><button onClick={() => { setSelectedProduct(p); setProductName(p.product_name); setDialog('edit') }}>Edit</button><button onClick={() => deleteProduct(p)}>Delete</button></div></td></tr>)}</tbody></table>}</div><div className="stock-table-foot stock-pagination"><span>Showing {filtered.length ? ((currentPage - 1) * pageSize + 1) : 0}–{Math.min(currentPage * pageSize, filtered.length)} of {filtered.length} filtered products · {products.length} total · Quantities in pieces</span><div><button className="secondary-btn" disabled={currentPage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button><span>Page {currentPage} of {pageCount}</span><button className="secondary-btn" disabled={currentPage >= pageCount} onClick={() => setPage((p) => Math.min(pageCount, p + 1))}>Next</button></div></div></>}
      {tab === 'locations' && <><div className="stock-subhead"><div><h3>Location-wise allocations</h3><p className="muted-copy">Workbook headings are retained as unclassified destinations until their business role is confirmed.</p></div><button className="primary-btn" onClick={() => setDialog('allocation')}><Icon name="plus" size={17}/> Allocate stock</button></div><div className="stock-table-wrap">{!data.allocations.length ? <div className="stock-empty">No location allocations recorded.</div> : <table className="stock-table"><thead><tr><th>Location</th><th>Product</th><th>Allocated quantity</th><th>Status</th><th>Date</th></tr></thead><tbody>{data.allocations.map((a) => <tr key={a.id}><td><strong>{locationLabel(data.locations.find((l) => l.id === a.location_id) || { location_name: 'Unknown' })}</strong></td><td>{products.find((p) => p.id === a.product_id)?.product_name || 'Unknown product'}</td><td>{qty(a.allocated_quantity)}</td><td>{a.status}</td><td>{dateLabel(a.allocation_date)}</td></tr>)}</tbody></table>}</div></>}
      {tab === 'transactions' && <><div className="stock-subhead"><div><h3>Stock movement history</h3><p className="muted-copy">Transactions are appended to the audit history.</p></div><button className="primary-btn" onClick={() => setDialog('transaction')}><Icon name="plus" size={17}/> Record movement</button></div><div className="stock-table-wrap">{!data.transactions.length ? <div className="stock-empty">No stock transactions recorded.</div> : <table className="stock-table"><thead><tr><th>Date</th><th>Product</th><th>Type</th><th>Quantity</th><th>Source</th><th>Destination</th><th>Reference</th><th>Remarks</th></tr></thead><tbody>{data.transactions.filter((t) => !date || String(t.transaction_date).slice(0,10) === date).map((t) => <tr key={t.id}><td>{dateLabel(t.transaction_date)}</td><td>{products.find((p) => p.id === t.product_id)?.product_name || 'Unknown product'}</td><td>{humanType(t.transaction_type)}</td><td>{qty(t.quantity)}</td><td>{data.locations.find((l)=>l.id===t.source_location_id)?.location_name || '—'}</td><td>{data.locations.find((l)=>l.id===t.destination_location_id)?.location_name || '—'}</td><td>{t.reference_number || '—'}</td><td>{t.remarks || '—'}</td></tr>)}</tbody></table>}</div></>}
    </section>

    {dialog && <div className="stock-modal-backdrop"><section className="stock-modal" role="dialog" aria-modal="true"><div className="stock-modal-head"><div><p className="stock-kicker">PRODUCTION MANAGEMENT</p><h3>{{ import: 'Import workbook', allocation: 'Allocate stock', transaction: 'Record stock movement', product: 'Add product', edit: 'Edit product', details: 'Product details' }[dialog]}</h3></div><button className="icon-btn" aria-label="Close" onClick={() => setDialog('')}><Icon name="close"/></button></div>
      {dialog === 'import' && <>{!preview ? <form onSubmit={previewFile} className="stock-form"><p className="muted-copy">Select the Excel Order Schedule. You’ll review products, named destinations and formula issues before confirming.</p><label>Excel workbook<input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => setFile(e.target.files?.[0] || null)} required/></label><div className="stock-modal-actions"><button className="secondary-btn" type="button" onClick={() => setDialog('')}>Cancel</button><button className="primary-btn" disabled={busy}>{busy ? 'Reading…' : 'Preview workbook'}</button></div></form> : <div className="stock-preview"><div className="notice warning">{preview.formula_note} Sheet: <strong>{preview.sheet_name}</strong>. {preview.flagged_count} rows contain flags; blocking invalid rows are skipped. Over-limit source allocations are retained in the import audit but not made active.</div>{preview.ignored_unnamed_columns?.length > 0 && <div className="notice info">Unnamed columns {preview.ignored_unnamed_columns.join(', ')} contain values and are excluded from named locations.</div>}<p><strong>{preview.valid_count}</strong> of {preview.rows.length} products are eligible to import · destinations: {preview.locations.map((x) => x.name).join(', ') || 'none detected'}</p><div className="stock-preview-table"><table className="stock-table"><thead><tr><th>Product</th><th>OB</th><th>Received</th><th>Dispatched</th><th>Calculated closing</th><th>Current / pending destinations</th><th>Review flags</th></tr></thead><tbody>{preview.rows.map((r) => <tr key={r.source_row}><td>{r.product_name}</td><td>{qty(r.opening)}</td><td>{qty(r.received)}</td><td>{qty(r.dispatched)}</td><td>{qty(r.closing)}</td><td>{[...r.allocations.map((a) => `Current · ${a.name}: ${qty(a.quantity)}`), ...r.pending_allocations.map((a) => `Pending · ${a.name}: ${qty(a.quantity)}`)].join(', ') || '—'}</td><td>{r.errors.length ? <span className="stock-error-list">{r.errors.slice(0,3).join(' ')}</span> : '—'}</td></tr>)}</tbody></table></div><div className="stock-modal-actions"><button className="secondary-btn" onClick={() => setPreview(null)}>Choose another file</button><button className="primary-btn" disabled={busy || !preview.valid_count} onClick={confirmImport}>{busy ? 'Importing…' : `Confirm import (${preview.valid_count})`}</button></div></div>}</>}
      {dialog === 'transaction' && <form onSubmit={submitTransaction} className="stock-form"><label>Pipe product<SearchableProductSelect label="Search pipe products" options={movementProductOptions} value={movementProductId} onChange={setMovementProductId} placeholder="Search workbook pipe names"/></label><label>Movement type<select name="transaction_type" required><option value="production">Production</option><option value="received">Received</option><option value="dispatch">Dispatch</option><option value="adjustment">Adjustment</option></select></label><label>Quantity<input name="quantity" type="number" min="0.001" step="0.001" required/></label><label>Transaction date<input name="transaction_date" type="datetime-local" defaultValue={new Date().toISOString().slice(0,16)} required/></label><label>Location<input name="location" list="stock-location-options" maxLength="120" required/><datalist id="stock-location-options">{data.locations.map((x) => <option key={x.id} value={x.location_name}/>)}</datalist></label><label>Reference number<input name="reference_number" maxLength="120"/></label><label>Remarks<textarea name="remarks" rows="2" maxLength="1000"/></label><div className="stock-modal-actions"><button className="secondary-btn" type="button" onClick={() => setDialog('')}>Cancel</button><button className="primary-btn" disabled={busy || !products.length || !movementProductId}>{busy ? 'Saving…' : 'Save movement'}</button></div></form>}
      {(dialog === 'product' || dialog === 'edit') && <form onSubmit={submitProduct} className="stock-form"><label>Pipe product name<SearchableProductSelect label="Search pipe product names" options={productNameOptions} value={productName} onChange={setProductName}/></label><label>Minimum stock<input name="minimum_stock" type="number" min="0" step="0.001" defaultValue={selectedProduct?.minimum_stock || 0}/></label><label>Unit<input name="unit" defaultValue={selectedProduct?.unit || 'pcs'} maxLength="24"/></label><div className="stock-modal-actions"><button className="secondary-btn" type="button" onClick={() => setDialog('')}>Cancel</button><button className="primary-btn" disabled={busy || !productName}>{busy ? 'Saving…' : 'Save product'}</button></div></form>}
      {dialog === 'details' && selectedProduct && <div className="stock-details"><div className="stock-detail-grid">{[['Product name',selectedProduct.product_name],['Minimum stock',`${qty(selectedProduct.minimum_stock)} ${selectedProduct.unit}`],['Opening balance',qty(selectedProduct.opening_balance)],['Received',qty(selectedProduct.received)],['Dispatched',qty(selectedProduct.dispatched)],['Closing stock',qty(selectedProduct.closing_stock)],['Running stock',qty(selectedProduct.running_stock)],['Pending allocations',qty(selectedProduct.pending_stock)],['Available stock',qty(selectedProduct.available_stock)],['Status',selectedProduct.status]].map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}</div><h4>Recent movements</h4>{data.transactions.filter((t)=>t.product_id===selectedProduct.id).slice(0,8).map((t)=><div className="stock-detail-movement" key={t.id}><span>{dateLabel(t.transaction_date)} · {humanType(t.transaction_type)}</span><strong>{qty(t.quantity)}</strong></div>)}{!data.transactions.some((t)=>t.product_id===selectedProduct.id)&&<p className="muted-copy">No movements recorded.</p>}<div className="stock-modal-actions"><button className="secondary-btn" onClick={()=>setDialog('')}>Close</button><button className="primary-btn" onClick={()=>{setProductName(selectedProduct.product_name);setDialog('edit')}}>Edit product</button></div></div>}
      {dialog === 'allocation' && <form onSubmit={submitAllocation} className="stock-form"><label>Product<select name="product_id" required>{products.map((p) => <option key={p.id} value={p.id}>{p.product_name} · available {qty(p.available_stock)}</option>)}</select></label><label>Location<input name="location_name" list="stock-location-options" maxLength="120" required placeholder="Choose an existing destination or enter a name"/><datalist id="stock-location-options">{data.locations.map((x) => <option key={x.id}>{x.location_name}</option>)}</datalist></label><label>Allocated quantity<input name="quantity" type="number" min="0.001" step="0.001" required/></label><label>Allocation date<input name="allocation_date" type="date" defaultValue={new Date().toISOString().slice(0,10)} required/></label><p className="muted-copy">Saving replaces the allocation for this product, location and date. Use a separate date to keep a new dated allocation record.</p><div className="stock-modal-actions"><button className="secondary-btn" type="button" onClick={() => setDialog('')}>Cancel</button><button className="primary-btn" disabled={busy || !products.length}>{busy ? 'Saving…' : 'Save allocation'}</button></div></form>}
    </section></div>}
  </div>
}
