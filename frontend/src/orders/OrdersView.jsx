import { useCallback, useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../api.js'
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
  return <div className="orders-page">
    <div className="orders-heading"><div><p className="stock-kicker">CUSTOMER ORDERS</p><h2>Orders</h2><p className="muted-copy">Review customer pipe enquiries and track their progress.</p></div><div className="stock-actions"><button className="secondary-btn" onClick={shareForm}><Icon name="link" size={17}/> Copy enquiry link</button><button className="icon-btn" aria-label="Refresh orders" onClick={refresh}><Icon name="refresh"/></button></div></div>
    {error && <div className="notice error" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
    {notice && <div className="notice success" role="status">{notice}<button onClick={() => setNotice('')}>Dismiss</button></div>}
    {loading ? <div className="panel orders-empty">Loading orders…</div> : <div className="orders-board">{STAGES.map((stage) => <section className="orders-column" key={stage.key}><header><h3>{stage.label}</h3><span>{byStage[stage.key].length}</span></header>{byStage[stage.key].length === 0 ? <p className="orders-empty">No orders in this stage.</p> : byStage[stage.key].map((order) => <article className="orders-card" key={order.id}><div className="orders-card-top"><strong>{order.customer_name}</strong><span>{order.reference}</span></div><p className="orders-contact">{order.mobile}{order.email ? ` · ${order.email}` : ''}</p><p className="orders-address">{order.delivery_location}</p><div className="orders-items">{(order.items || []).map((item, index) => <div className="orders-item" key={`${item.pipe_class}-${item.inches}-${index}`}><strong>{item.inches}″ · {item.pipe_class}</strong><span>{qty(item.quantity)} {item.unit === 'pcs' ? 'Pieces' : 'Bundles'}</span></div>)}</div>{order.remarks && <p className="orders-remarks">{order.remarks}</p>}<small className="orders-date">Received {dateLabel(order.submitted_at)}</small><label className="orders-stage-select">Order stage<select value={order.status} disabled={busyId === order.id} onChange={(event) => updateStage(order, event.target.value)}>{STAGES.map((option) => <option value={option.key} key={option.key}>{option.label}</option>)}</select></label></article>)}</section>)}</div>}
  </div>
}
