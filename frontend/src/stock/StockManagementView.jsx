import { useEffect, useState } from 'react'
import { apiFetch, apiFetchRaw } from '../api.js'
import Icon from '../components/Icon.jsx'
import Badge from '../components/Badge.jsx'
import { downloadResponse } from '../utils/download.js'
import './stock.css'

const qty = (value) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }).format(Number(value || 0))
const dateLabel = (value) => value ? new Date(value).toLocaleDateString('en-IN') : '—'
const money = (value) => value == null ? '—' : `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Number(value))}`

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
  const [productionGroups, setProductionGroups] = useState([])
  const [readyGroups, setReadyGroups] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const applyQueue = (queue) => {
    setProductionGroups(queue.groups || [])
    setReadyGroups(queue.readyGroups || [])
  }
  const loadProductionQueue = async () => applyQueue(await apiFetch('/stock/production-queue'))

  useEffect(() => {
    let active = true
    apiFetch('/stock/production-queue')
      .then((queue) => { if (active) applyQueue(queue) })
      .catch((e) => { if (active) setError(e.message || 'Could not load the production queue.') })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const refresh = async () => {
    setLoading(true); setError('')
    try { await loadProductionQueue() } catch (e) { setError(e.message || 'Could not load the production queue.') } finally { setLoading(false) }
  }
  const request = (path, body) => apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const shareOrderForm = async () => {
    const url = `${window.location.origin}/customer-pipe-order`
    try { await navigator.clipboard.writeText(url); setNotice('Customer pipe order form link copied.') }
    catch { window.prompt('Copy this customer pipe order form link:', url) }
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

  return <div className="stock-page">
    <div className="stock-heading"><div><p className="stock-kicker">PRODUCTION OPERATIONS</p><h2>Production Management</h2><p className="muted-copy">Review enquiries approved for production, merge them by party, then approve each party for dispatch.</p></div><div className="stock-actions"><button className="secondary-btn" onClick={shareOrderForm}><Icon name="link" size={17}/> Share pipe order form</button><button className="secondary-btn" onClick={exportProductionQueue} disabled={!productionGroups.length && !readyGroups.length}><Icon name="download" size={17}/> Export party-wise Excel</button><button className="icon-btn" aria-label="Refresh production queue" onClick={refresh}><Icon name="refresh"/></button></div></div>
    {error && <div className="notice error" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
    {notice && <div className="notice success" role="status">{notice}<button onClick={() => setNotice('')}>Dismiss</button></div>}
    <section className="stock-panel">
      <div className="stock-subhead">
        <div>
          <h3>Enquiries approved for production</h3>
          <p className="muted-copy">Enquiries from the same party are merged into one production block. Quantities are added together per pipe size and class across all of that party’s enquiries.</p>
        </div>
      </div>
      <div className="stock-table-wrap">
        {loading
          ? <p className="muted-copy stock-empty">Loading production queue…</p>
          : !productionGroups.length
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
    </section>
  </div>
}
