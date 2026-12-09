import { useCallback, useEffect, useState } from 'react'
import { apiFetch, apiFetchRaw } from '../api.js'
import Icon from '../components/Icon.jsx'
import './orders.css'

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

  const updateOrder = async (order, status) => {
    setBusyId(order.id); setError(''); setNotice('')
    try {
      const result = await apiFetch(`/customer-pipe-orders/${order.id}/status`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) })
      if (status === 'dispatched') {
        setOrders((rows) => rows.filter((row) => row.id !== order.id))
        setNotice(`${order.reference} dispatched and removed as completed.`)
      } else {
        setOrders((rows) => rows.map((row) => row.id === order.id ? { ...row, ...result.order } : row))
        setNotice(`${order.reference} approved.`)
      }
    } catch (e) { setError(e.message || 'Could not update the order.') }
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
  return <div className="orders-page">
    <div className="orders-heading"><div><p className="stock-kicker">CUSTOMER ORDERS</p><h2>Orders</h2><p className="muted-copy">Approve new orders to mark them ready for dispatch. Dispatching removes a completed order.</p></div><div className="stock-actions"><button className="secondary-btn" onClick={shareForm}><Icon name="link" size={17}/> Copy enquiry link</button><button className="secondary-btn" onClick={exportOrders}><Icon name="download" size={17}/> Export Excel</button><button className="icon-btn" aria-label="Refresh orders" onClick={refresh}><Icon name="refresh"/></button></div></div>
    {error && <div className="notice error" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
    {notice && <div className="notice success" role="status">{notice}<button onClick={() => setNotice('')}>Dismiss</button></div>}
    <section className="orders-full-page"><header className="orders-page-title"><div><p className="stock-kicker">CURRENT ORDERS</p><h3>Customer orders</h3><p className="muted-copy">{orders.length} {orders.length === 1 ? 'order' : 'orders'}</p></div></header>
      {loading ? <div className="orders-empty">Loading orders…</div> : !orders.length ? <div className="orders-empty">No active customer orders.</div> : <div className="orders-list">{orders.map((order) => {
        const approved = order.status === 'approved'
        return <article className={`orders-card${approved ? ' is-approved' : ''}`} key={order.id}>
          <div className="orders-card-actions"><details className="orders-details"><summary className="orders-summary"><strong>{order.customer_name}</strong><span>{order.reference}</span></summary><div className="orders-expanded">
            <div className="orders-date-grid"><div><small>Order received date and time</small><strong>{dateLabel(order.submitted_at)}</strong></div><div><small>Last stage update</small><strong>{dateLabel(order.updated_at || order.submitted_at)}</strong></div></div>
            <p className="orders-contact">{order.mobile}{order.email ? ` · ${order.email}` : ''}</p><p className="orders-address">{order.delivery_location}</p>
            <div className="orders-items">{(order.items || []).map((item, index) => <div className="orders-item orders-priced-item" key={`${item.pipe_class}-${item.inches}-${index}`}><strong>{item.inches}″ · {item.pipe_class}</strong><span>{qty(item.quantity)} {item.unit === 'pcs' ? 'Pieces' : `Bundles (${item.pieces_per_bundle ?? '—'} pcs/bundle)`}</span><small>{item.rate_per_piece == null ? 'Rate unavailable for this class and size' : `₹${qty(item.rate_per_piece)} / piece · Line total ₹${qty(item.line_total)}`}</small></div>)}</div>
            {order.estimated_total == null ? <p className="orders-total unavailable">Estimated total unavailable for one or more items</p> : <p className="orders-total">Total amount <strong>₹{qty(order.estimated_total)}</strong></p>}{order.remarks && <p className="orders-remarks">{order.remarks}</p>}
          </div></details><span className={`orders-status${approved ? ' approved' : ''}`}>{approved ? 'Approved' : 'Received'}</span>
          {approved ? <button className="primary-btn orders-action dispatch" disabled={busyId === order.id} onClick={() => updateOrder(order, 'dispatched')}>{busyId === order.id ? 'Dispatching…' : 'Dispatch order'}</button> : <button className="primary-btn orders-action" disabled={busyId === order.id} onClick={() => updateOrder(order, 'approved')}>{busyId === order.id ? 'Approving…' : 'Approve order'}</button>}</div>
        </article>
      })}</div>}
    </section>
  </div>
}
