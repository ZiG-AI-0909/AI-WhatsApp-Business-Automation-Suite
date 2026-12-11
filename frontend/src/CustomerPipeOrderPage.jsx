import { useState } from 'react'
import { API_URL } from './api.js'
import BrandLogo from './components/BrandLogo.jsx'
import ThemeToggle from './components/ThemeToggle.jsx'
import Icon from './components/Icon.jsx'
import SearchableProductSelect from './stock/SearchableProductSelect.jsx'

// Standard packing from the 04 Dec 2026 price list: pieces per bundle.
const PACKING = {
  '1.00': { V4: 25, Eco: 25, Deluxe: 25, 'Super Deluxe': 25, Gold: 25 },
  '1.25': { V4: 25, Eco: 25, Deluxe: 20, 'Super Deluxe': 20, Gold: 20, 'Super Heavy': 15 },
  '1.50': { Eco: 25, Deluxe: 25, 'Super Deluxe': 15, Gold: 15, 'Super Heavy': 15 },
  '2.00': { Eco: 15, Deluxe: 15, 'Deluxe Plus': 15, 'Super Deluxe': 15, Gold: 10, 'Super Heavy': 10 },
  '2.50': { Deluxe: 10, 'Super Deluxe': 10, 'Ultra Deluxe': 10, Gold: 6, 'Super Heavy': 6 },
  '3.00': { Deluxe: 5, 'Super Deluxe': 5, Gold: 5, 'Super Heavy': 5 },
  '4.00': { Deluxe: 5, 'Super Deluxe': 5, Gold: 3, 'Super Heavy': 3 },
}
const PIPE_SIZES = Object.keys(PACKING)
const MM = { '1.00': 25, '1.25': 32, '1.50': 40, '2.00': 50, '2.50': 63, '3.00': 80, '4.00': 100 }
const sizeLabel = (size) => `${size}″ (${MM[size]} mm)`
const classesFor = (size) => Object.keys(PACKING[size] || {})
const packingFor = (item) => PACKING[item.inches]?.[item.pipe_class] || null

export default function CustomerPipeOrderPage() {
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [items, setItems] = useState([{ pipe_class: '', inches: '', quantity: '', unit: 'bundles' }])
  const submit = async (event) => {
    event.preventDefault(); setBusy(true); setError(''); setStatus('')
    if (items.some((item) => !item.inches || !item.pipe_class || !(Number(item.quantity) > 0))) { setError('Choose a size and class and enter a quantity in bundles for every row.'); setBusy(false); return }
    const form = new FormData(event.currentTarget)
    form.delete('quantity'); form.delete('unit')
    const payload = Object.fromEntries(form.entries()); payload.items = items.map((item) => ({ ...item, quantity: Number(item.quantity), unit: 'bundles' }))
    try {
      const response = await fetch(`${API_URL}/public/customer-pipe-orders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not submit your order request.')
      setStatus(`Thank you. Your pipe order request ${result.reference} has been received.`); event.currentTarget.reset(); setItems([{ pipe_class: '', inches: '', quantity: '', unit: 'bundles' }])
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  return <div className="kyc-page tech-page" lang="en"><header className="landing-header tech-header"><div className="landing-header-inner"><span className="landing-brand"><BrandLogo height={28}/></span><span className="kyc-header-title">Customer Pipe Order</span><ThemeToggle/></div></header><main className="kyc-main tech-main" id="main-content">{status ? <section className="panel kyc-success" aria-live="polite"><span className="kyc-success-icon" aria-hidden="true"><Icon name="check-circle" size={40}/></span><h1>Thank you. Your enquiry has been submitted.</h1><p>Your reference number is</p><p className="kyc-reference">{status.split(' ').at(-1)}</p><p className="muted-copy">Our team will contact you to confirm pipe availability, pricing, and delivery details.</p><div className="button-row"><button type="button" className="secondary-btn" onClick={()=>{setStatus('');setItems([{pipe_class:'',inches:'',quantity:'',unit:'pcs'}])}}>Submit another enquiry</button></div></section>:<form className="kyc-form" onSubmit={submit}><section className="kyc-intro tech-intro"><p className="eyebrow">Sudarshan Extrusions Pvt. Ltd. | Pipes &amp; Fittings</p><h1>Customer Pipe Order Form</h1><p className="muted-copy">Share your contact and delivery details, then list the pipes you need. Fields marked <span className="kyc-required">*</span> are required.</p><div className="notice info"><div>Select the pipe class and size in inches for each item. Our team will contact you to confirm availability and pricing. Submitting this form is an enquiry; it does not confirm an order.</div></div></section><section className="panel kyc-section"><header className="kyc-section-head"><span className="kyc-section-number">1</span><div><h2>Customer Details</h2></div></header><div className="kyc-grid"><label className="kyc-field"><span className="kyc-label">Customer / Business Name <span className="kyc-required">*</span></span><input name="customer_name" required minLength="2" maxLength="120" autoComplete="name"/></label><label className="kyc-field"><span className="kyc-label">Mobile Number <span className="kyc-required">*</span></span><input name="mobile" type="tel" required pattern="[6-9][0-9]{9}" maxLength="10" inputMode="numeric" autoComplete="tel" placeholder="10-digit mobile number"/></label><label className="kyc-field"><span className="kyc-label">Email Address (optional)</span><input name="email" type="email" maxLength="180" autoComplete="email"/></label><label className="kyc-field is-wide"><span className="kyc-label">Delivery Address / Location <span className="kyc-required">*</span></span><textarea name="delivery_location" required minLength="4" maxLength="500" rows="3" autoComplete="street-address"/></label><label className="kyc-field is-wide"><span className="kyc-label">Bill To</span><textarea name="billing_address" maxLength="500" rows="2" placeholder="Billing name and address"/></label><label className="kyc-field is-wide"><span className="kyc-label">Ship To</span><textarea name="shipping_address" maxLength="500" rows="2" placeholder="Shipping name and address"/></label><label className="kyc-field"><span className="kyc-label">GST No.</span><input name="gst_number" maxLength="15" pattern="[0-9]{2}[A-Za-z]{5}[0-9]{4}[A-Za-z][1-9A-Za-z]Z[0-9A-Za-z]" autoComplete="off" placeholder="15-character GSTIN" onInput={(e) => { e.currentTarget.value = e.currentTarget.value.toUpperCase() }}/></label><label className="kyc-field"><span className="kyc-label">Pincode Number <span className="kyc-required">*</span></span><input name="pincode" required inputMode="numeric" pattern="[1-9][0-9]{5}" maxLength="6" autoComplete="postal-code" placeholder="6-digit pincode"/></label></div></section><section className="panel kyc-section"><header className="kyc-section-head"><span className="kyc-section-number">2</span><div><h2>Pipe Requirements</h2><p className="muted-copy">Choose the size and class; pieces are calculated automatically from the standard packing. Quantity is entered in bundles.</p></div></header>
      <div className="kyc-order-chart-wrap"><table className="kyc-order-chart"><thead><tr><th>Size</th><th>Class</th><th>Quantity (bundles) <span className="kyc-required">*</span></th><th>Pieces</th><th>Standard packing</th><th aria-label="Remove"/></tr></thead><tbody>
        {items.map((item,index)=>{const packing=packingFor(item);const pieces=packing&&Number(item.quantity)>0?Math.round(Number(item.quantity)*packing*1000)/1000:null;return <tr key={index}>
          <td data-label="Size"><SearchableProductSelect label={`Size for row ${index+1}`} options={PIPE_SIZES.map(size=>({value:size,label:sizeLabel(size)}))} value={item.inches} onChange={value=>setItems(rows=>rows.map((row,i)=>i===index?{...row,inches:value,pipe_class:classesFor(value).includes(row.pipe_class)?row.pipe_class:''}:row))} placeholder="Search size, e.g. 1.5 or 40"/></td>
          <td data-label="Class"><select required aria-label={`Class for row ${index+1}`} value={item.pipe_class} disabled={!item.inches} onChange={e=>setItems(rows=>rows.map((row,i)=>i===index?{...row,pipe_class:e.target.value}:row))}><option value="">{item.inches?'Select class':'Select size first'}</option>{classesFor(item.inches).map(name=><option key={name} value={name}>{name}</option>)}</select></td>
          <td data-label="Quantity (bundles)"><input type="number" required min="0.001" max="999999999" step="0.001" inputMode="decimal" aria-label={`Quantity in bundles for row ${index+1}`} value={item.quantity} onChange={e=>setItems(rows=>rows.map((row,i)=>i===index?{...row,quantity:e.target.value}:row))}/></td>
          <td className="kyc-chart-pieces" data-label="Pieces">{pieces==null?'—':pieces}<small>{pieces==null?'':' pcs'}</small></td>
          <td data-label="Standard packing">{packing?`${packing} pcs/bundle`:'—'}</td>
          <td className="kyc-chart-remove">{items.length>1&&<button className="kyc-remove-item" type="button" onClick={()=>setItems(rows=>rows.filter((_,i)=>i!==index))} aria-label={`Remove row ${index+1}`}>×</button>}</td>
        </tr>})}
      </tbody></table></div>
      <div className="button-row"><button className="secondary-btn kyc-add-item" type="button" onClick={()=>setItems(rows=>[...rows,{pipe_class:'',inches:'',quantity:'',unit:'bundles'}])}>+ Add more</button></div>
      <label className="kyc-field" style={{marginTop:16}}><span className="kyc-label">Additional Requirements (optional)</span><textarea name="remarks" maxLength="1000" rows="3" placeholder="Preferred delivery date, fittings, or other requirements"/></label></section>{error&&<div className="notice error" role="alert">{error}</div>}<div className="kyc-submit-bar"><button className="primary-btn" disabled={busy}>{busy?'Submitting…':'Submit Pipe Enquiry'}</button></div></form>}</main></div>
}
