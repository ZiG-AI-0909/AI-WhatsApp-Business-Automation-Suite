import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiFetch, apiFetchRaw } from '../api.js'
import Icon from '../components/Icon.jsx'
import './orders.css'

const STAGES = [
  { key: 'received', label: 'Order Received' },
  { key: 'approved', label: 'Order Approved' },
  { key: 'dispatched', label: 'Order Dispatched' },
]
const qty = (value) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }).format(Number(value || 0))
const dateLabel = (value) => value ? new Date(value).toLocaleString('en-IN') : '—'

export default function OrdersView() {
  const [orders, setOrders] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState('')
  const [notice, setNotice] = useState('')
  const [activeStage, setActiveStage] = useState('received')
  const refresh = useCallback(async () => {
    setLoading(true); setError('')
    try { const result = await apiFetch('/customer-pipe-orders'); setOrders(result.orders || []) }
    catch (e) { setError(e.message || 'Could not load orders.') }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { refresh() }, [refresh])
  const byStage = useMemo(() => Object.fromEntries(STAGES.map((stage) => [stage.key, orders.filter((order) => order.status === stage.key)])), [orders])
  const updateStage = async (order, status) => {
    setBusyId(order.id); setError(''); setNotice('')
    try {
      const result = await apiFetch(`/customer-pipe-orders/${order.id}/status`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) })
      setOrders((rows) => rows.map((row) => row.id === order.id ? { ...row, ...result.order } : row))
      setNotice(`${order.reference} moved to ${STAGES.find((stage) => stage.key === status).label.toLowerCase()}.`)
    } catch (e) { setError(e.message || 'Could not update order stage.') }
    finally { setBusyId('') }
  }
  const shareForm = async () => {
    const url = `${window.location.origin}/customer-pipe-order`
    try { await navigator.clipboard.writeText(url); setNotice('Customer order enquiry link copied.') }
    catch { window.prompt('Copy this customer order enquiry link:', url) }
  }
  const exportOrders = async () => {
    try {
      const response = await apiFetchRaw('/customer-pipe-orders/export/excel')
      if (!response.ok) throw new Error('Could not export orders.')
      const blob = await response.blob(); const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'customer-orders.xlsx'; anchor.click(); URL.revokeObjectURL(url)
    } catch (e) { setError(e.message || 'Could not export orders.') }
  }
  const currentStage = STAGES.find((stage) => stage.key === activeStage) || STAGES[0]
  const stageOrders = byStage[activeStage] || []
  return <div className="orders-page">
    <div className="orders-heading"><div><p className="stock-kicker">CUSTOMER ORDERS</p><h2>Orders</h2><p className="muted-copy">Review enquiries, estimated amounts, and order progress. Rates use the supplied 04 Dec 2026 price list (MRP per 3 m piece, including GST).</p></div><div className="stock-actions"><button className="secondary-btn" onClick={shareForm}><Icon name="link" size={17}/> Copy enquiry link</button><button className="secondary-btn" onClick={exportOrders}><Icon name="download" size={17}/> Export Excel</button><button className="icon-btn" aria-label="Refresh orders" onClick={refresh}><Icon name="refresh"/></button></div></div>
    {error && <div className="notice error" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
    {notice && <div className="notice success" role="status">{notice}<button onClick={() => setNotice('')}>Dismiss</button></div>}
    <nav className="orders-stage-nav" role="tablist" aria-label="Order stages">{STAGES.map((stage) => <button type="button" role="tab" id={`orders-tab-${stage.key}`} aria-selected={activeStage === stage.key} className={activeStage === stage.key ? 'active' : ''} key={stage.key} onClick={() => setActiveStage(stage.key)}><span>{stage.label}</span><strong>{byStage[stage.key].length}</strong></button>)}</nav>
    <section className="orders-full-page" role="tabpanel" aria-labelledby={`orders-tab-${activeStage}`}><header className="orders-page-title"><div><p className="stock-kicker">ORDER STAGE</p><h3>{currentStage.label}</h3><p className="muted-copy">{stageOrders.length} {stageOrders.length === 1 ? 'order' : 'orders'}</p></div></header>
      {loading ? <div className="orders-empty">Loading orders…</div> : !stageOrders.length ? <div className="orders-empty">No orders in {currentStage.label.toLowerCase()}.</div> : <div className="orders-list">{stageOrders.map((order) => <article className="orders-card" key={order.id}><details className="orders-details"><summary className="orders-summary"><strong>{order.customer_name}</strong><span>{order.reference}</span></summary><div className="orders-expanded"><div className="orders-date-grid"><div><small>Order received date</small><strong>{dateLabel(order.submitted_at)}</strong></div><div><small>Last stage update</small><strong>{dateLabel(order.updated_at || order.submitted_at)}</strong></div></div><p className="orders-contact">{order.mobile}{order.email ? ` · ${order.email}` : ''}</p><p className="orders-address">{order.delivery_location}</p><div className="orders-items">{(order.items || []).map((item, index) => <div className="orders-item orders-priced-item" key={`${item.pipe_class}-${item.inches}-${index}`}><strong>{item.inches}″ · {item.pipe_class}</strong><span>{qty(item.quantity)} {item.unit === 'pcs' ? 'Pieces' : `Bundles (${item.pieces_per_bundle ?? '—'} pcs/bundle)`}</span><small>{item.rate_per_piece == null ? 'Rate unavailable for this class and size' : `₹${qty(item.rate_per_piece)} / piece · Line total ₹${qty(item.line_total)}`}</small></div>)}</div>{order.estimated_total == null ? <p className="orders-total unavailable">Estimated total unavailable for one or more items</p> : <p className="orders-total">Total amount <strong>₹{qty(order.estimated_total)}</strong></p>}{order.remarks && <p className="orders-remarks">{order.remarks}</p>}<label className="orders-stage-select">Order stage<select value={order.status} disabled={busyId === order.id} onChange={(event) => updateStage(order, event.target.value)}>{STAGES.map((option) => <option value={option.key} key={option.key}>{option.label}</option>)}</select></label></div></details></article>)}</div>}
    </section>
  </div>
}
