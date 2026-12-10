import { useEffect, useState } from 'react'
import { apiFetch, apiFetchRaw } from '../api.js'
import Icon from '../components/Icon.jsx'
import Badge from '../components/Badge.jsx'
import { downloadResponse } from '../utils/download.js'
import './stock.css'

const qty = (value) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }).format(Number(value || 0))
const money = (value) => value == null ? '—' : `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Number(value))}`
const IST_DATE = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
// All times on the production sheet follow the portal's 12-hour clock (India time).
const IST_TIME = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
const validDate = (value) => value && !Number.isNaN(new Date(value).getTime()) ? new Date(value) : null
const dayLabel = (value) => validDate(value) ? IST_DATE.format(new Date(value)) : '—'
const timeLabel = (value) => validDate(value) ? IST_TIME.format(new Date(value)) : '—'

// Merge every approved party's pipe lines into one production requirement so
// the factory can see the total pieces to produce across all businesses.
function combinedPipeChart(groups) {
  const rows = new Map()
  for (const group of groups) {
    for (const item of group.items || []) {
      const key = `${item.inches || ''}|${item.pipe_class || ''}`
      if (!rows.has(key)) rows.set(key, { inches: item.inches, pipe_class: item.pipe_class, bundles: 0, pieces: 0, parties: new Set() })
      const row = rows.get(key)
      if (item.unit === 'bundles') row.bundles += Number(item.quantity) || 0
      row.pieces += Number(item.pieces) || 0
      row.parties.add(group.party)
    }
  }
  return [...rows.values()].map((row) => ({ ...row, parties: [...row.parties] }))
    .sort((a, b) => Number(a.inches) - Number(b.inches) || String(a.pipe_class).localeCompare(String(b.pipe_class)))
}

function CombinedProduction({ groups }) {
  const rows = combinedPipeChart(groups)
  const totalPieces = rows.reduce((sum, row) => sum + row.pieces, 0)
  const enquiries = groups.reduce((sum, group) => sum + group.order_count, 0)
  return <section className="stock-panel production-combined">
    <div className="stock-subhead">
      <div><p className="stock-kicker">ALL PARTIES TOGETHER</p><h3>Total pipe production required</h3><p className="muted-copy">Every approved party is combined below, so the factory produces the total quantity of each size and class in one chart.</p></div>
      <div className="production-combined-total"><strong>{qty(totalPieces)} pcs</strong><span>{groups.length} {groups.length === 1 ? 'party' : 'parties'} · {enquiries} {enquiries === 1 ? 'enquiry' : 'enquiries'}</span></div>
    </div>
    <div className="stock-table-wrap">
      <table className="stock-table production-table production-combined-table">
        <thead><tr><th>Pipe size</th><th>Class</th><th className="num">Bundles</th><th className="num">Pieces to produce</th><th>Parties</th></tr></thead>
        <tbody>
          {rows.map((row) => <tr key={`${row.inches}|${row.pipe_class}`}>
            <td>{row.inches ? `${row.inches}″` : '—'}</td>
            <td>{row.pipe_class || '—'}</td>
            <td className="num">{row.bundles ? qty(row.bundles) : '—'}</td>
            <td className="num"><strong>{qty(row.pieces)} pcs</strong></td>
            <td className="production-combined-parties">{row.parties.join(', ')}</td>
          </tr>)}
          <tr className="production-party-total"><td colSpan={3}>Total across all parties</td><td className="num">{qty(totalPieces)} pcs</td><td/></tr>
        </tbody>
      </table>
    </div>
  </section>
}

function PartyList({ groups, ready, busy, onOpen, onAction, onExport }) {
  return <div className="stock-table-wrap">
    <table className="stock-table production-table">
      <thead><tr><th>Business name</th><th>Mobile</th><th className="num">Enquiries</th><th className="num">Total pieces</th><th className="num">Estimated value</th><th>Latest approval</th><th/></tr></thead>
      <tbody>{groups.map((group) => <tr className="production-party-row" key={group.party}>
        <td><div className="production-party-name"><button className="production-party-link" onClick={() => onOpen(group)}>{group.party}<Icon name="chevron-right" size={14}/></button>{ready && <span className="production-ready-tag">Approved</span>}</div></td>
        <td>{group.mobiles.join(', ') || '—'}</td>
        <td className="num">{group.order_count}</td>
        <td className="num">{qty(group.pieces_total)} pcs</td>
        <td className="num">{money(group.estimated_total)}</td>
        <td className="production-approved-cell">{dayLabel(group.latest_approval)}<small>{timeLabel(group.latest_approval)}</small></td>
        <td className="production-row-action">{ready
          ? <><button className="secondary-btn production-export-btn" onClick={() => onExport(group)} disabled={busy}>Export Excel</button><button className="production-dispatch-btn" onClick={() => onAction(group)} disabled={busy}>Dispatched</button></>
          : <button className="production-approve-btn" onClick={() => onAction(group)} disabled={busy}>Approve for dispatch</button>}</td>
      </tr>)}</tbody>
    </table>
  </div>
}

function PartySheet({ group, ready, busy, onBack, onApprove, onDispatch, onExport }) {
  return <div className="production-sheet">
    <div className={`production-sheet-head${ready ? ' ready' : ''}`}>
      <div>
        <p className="stock-kicker">{ready ? 'APPROVED FOR DISPATCH' : 'PRODUCTION SHEET'}</p>
        <h2>{group.party}</h2>
        <p className="muted-copy">{group.mobiles.join(', ') || 'No mobile on file'}{group.orders.some((o) => o.delivery_location) ? ` · ${[...new Set(group.orders.map((o) => o.delivery_location).filter(Boolean))].join(' · ')}` : ''}</p>
      </div>
      <div className="stock-actions">
        <button className="secondary-btn production-back" onClick={onBack}>← All parties</button>
        <Badge tone="success" dot>{group.order_count === 1 ? '1 enquiry' : `${group.order_count} enquiries merged`}</Badge>
        {ready
          ? <><button className="secondary-btn production-export-btn" onClick={() => onExport(group)} disabled={busy}>Export Excel</button><button className="production-dispatch-btn" onClick={() => onDispatch(group)} disabled={busy}>Dispatched</button></>
          : <button className="production-approve-btn" onClick={() => onApprove(group)} disabled={busy}>Approve for dispatch</button>}
      </div>
    </div>
    <div className="stock-table-wrap">
      <table className="stock-table production-detail-table">
        <thead><tr><th>Enquiry</th><th>Date</th><th>Time</th><th>Pipe item</th><th className="num">Quantity</th><th className="num">Pieces / bundle</th><th className="num">Rate / piece</th><th className="num">Estimated value</th></tr></thead>
        <tbody>
          {group.orders.flatMap((order) => {
            const items = order.items?.length ? order.items : [{ inches: null, pipe_class: '—', quantity: 0, unit: 'pcs' }]
            return items.map((item, index) => <tr key={`${order.id}-${index}`}>
              {index === 0 && <>
                <td rowSpan={items.length} className="production-detail-ref"><strong>{order.reference}</strong><small>{order.delivery_location || 'No delivery location'}</small></td>
                <td rowSpan={items.length}>{dayLabel(order.submitted_at)}</td>
                <td rowSpan={items.length}>{timeLabel(order.submitted_at)}</td>
              </>}
              <td>{item.inches ? `${item.inches}″ · ${item.pipe_class}` : item.pipe_class}</td>
              <td className="num">{qty(item.quantity)} {item.unit === 'bundles' ? 'bundles' : 'pcs'}</td>
              <td className="num">{item.unit === 'bundles' && item.pieces_per_bundle ? `${qty(item.pieces_per_bundle)} pcs` : '—'}</td>
              <td className="num">{item.rate_per_piece == null ? '—' : money(item.rate_per_piece)}</td>
              <td className="num">{item.line_total == null ? '—' : money(item.line_total)}</td>
            </tr>)
          })}
          <tr className="production-party-total">
            <td colSpan={4}>Party total</td>
            <td className="num">{qty(group.pieces_total)} pcs</td>
            <td/>
            <td/>
            <td className="num">{money(group.estimated_total)}</td>
          </tr>
        </tbody>
      </table>
    </div>
    {group.orders.some((order) => order.remarks) && <div className="production-remarks">
      <h4>Remarks</h4>
      {group.orders.filter((order) => order.remarks).map((order) => <p key={order.id}><span>{order.reference}</span>{order.remarks}</p>)}
    </div>}
  </div>
}

export default function ProductionManagementView() {
  const [productionGroups, setProductionGroups] = useState([])
  const [readyGroups, setReadyGroups] = useState([])
  const [selected, setSelected] = useState(null)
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

  const selectedGroup = selected ? [...productionGroups, ...readyGroups].find((group) => group.party === selected.party) : null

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
      setSelected(null)
      setNotice(`${group.party} approved for dispatch and moved to the green dispatch list.`)
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const dispatchReadyGroup = async (group) => {
    if (!window.confirm(`Mark ${group.party} as dispatched? ${group.order_count === 1 ? 'This enquiry' : `These ${group.order_count} enquiries`} will be deleted from the dispatch list.`)) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await request('/stock/production-queue/dispatch', { ids: group.orders.map((order) => order.id) })
      await loadProductionQueue()
      setSelected(null)
      setNotice(`${group.party} marked as dispatched. ${result.dispatched === 1 ? '1 enquiry' : `${result.dispatched} enquiries`} removed.`)
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const exportParty = async (group) => {
    setError(''); setNotice('')
    try {
      const response = await apiFetchRaw(`/stock/production-queue/export?status=ready_for_dispatch&party=${encodeURIComponent(group.party)}`)
      await downloadResponse(response, `${group.party.replace(/[^\w.-]+/g, '-')}-dispatch.xlsx`)
    } catch (e) { setError(e.message || 'Could not export this party.') }
  }

  return <div className="stock-page">
    <div className="stock-heading"><div><p className="stock-kicker">PRODUCTION OPERATIONS</p><h2>Production Management</h2><p className="muted-copy">Enquiries approved for production are listed by business name. Open a business to see its full sheet, then approve it for dispatch.</p></div><div className="stock-actions"><button className="secondary-btn" onClick={shareOrderForm}><Icon name="link" size={17}/> Share pipe order form</button><button className="icon-btn" aria-label="Refresh production queue" onClick={refresh}><Icon name="refresh"/></button></div></div>
    {error && <div className="notice error" role="alert">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
    {notice && <div className="notice success" role="status">{notice}<button onClick={() => setNotice('')}>Dismiss</button></div>}
    {selectedGroup
      ? <section className="stock-panel"><PartySheet group={selectedGroup} ready={selected.ready} busy={busy} onBack={() => setSelected(null)} onApprove={approveForDispatch} onDispatch={dispatchReadyGroup} onExport={exportParty}/></section>
      : <>
        {productionGroups.length > 0 && <CombinedProduction groups={productionGroups}/>}
        <section className="stock-panel">
        <div className="stock-subhead">
          <div><h3>Approved for production</h3><p className="muted-copy">Click a business name to open its production sheet with dates, timings and every pipe line.</p></div>
          <span className="production-count">{productionGroups.length} {productionGroups.length === 1 ? 'business' : 'businesses'}</span>
        </div>
        {loading
          ? <p className="muted-copy stock-empty">Loading production queue…</p>
          : !productionGroups.length
            ? <div className="stock-empty"><strong>No enquiries waiting for production</strong><p>Approve an enquiry on the Orders page and its business name will appear here.</p></div>
            : <PartyList groups={productionGroups} ready={false} busy={busy} onOpen={(group) => setSelected({ party: group.party, ready: false })} onAction={approveForDispatch}/>}
        {readyGroups.length > 0 && <section className="production-ready-section">
          <div className="stock-subhead">
            <div><h3>Approved for dispatch</h3><p className="muted-copy">These businesses are produced and waiting to leave. Clicking Dispatched deletes their enquiries from this list.</p></div>
            <span className="production-count">{readyGroups.length} {readyGroups.length === 1 ? 'business' : 'businesses'}</span>
          </div>
          <PartyList groups={readyGroups} ready busy={busy} onOpen={(group) => setSelected({ party: group.party, ready: true })} onAction={dispatchReadyGroup} onExport={exportParty}/>
        </section>}
        </section>
      </>}
  </div>
}
