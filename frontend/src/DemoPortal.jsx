import { useState } from 'react'
import './App.css'
import BrandLogo from './components/BrandLogo.jsx'
import Icon from './components/Icon.jsx'
import ThemeToggle from './components/ThemeToggle.jsx'

// ─────────────────────────────────────────────────────────────────────────────
// Public view-only demo portal (/demo or #/demo).
// Renders every module with fictional / masked sample data only. It never
// imports the API client or Supabase, and every control is disabled.
// ─────────────────────────────────────────────────────────────────────────────

const NAV_GROUPS = [
  { title: 'Overview', items: ['Dashboard'] },
  { title: 'WhatsApp', items: ['WhatsApp Connection', 'Inbox', 'Campaigns', 'Contacts', 'Templates', 'Knowledge Base', 'Analytics'] },
  { title: 'Email', items: ['Email Campaigns'] },
  { title: 'Documents', items: ['Document Intelligence', 'Image Extractor', 'Submitted Forms'] },
  { title: 'Operations', items: ['Production Management', 'Orders', 'Factory'] },
  { title: 'Export', items: ['Proforma Maker'] },
  { title: 'AI tools', items: ['Ask AI'] },
  { title: 'Setup', items: ['Team & access', 'Storage', 'Settings'] },
]

const NAV_META = {
  Dashboard: { icon: 'dashboard' },
  Analytics: { icon: 'chart' },
  Inbox: { icon: 'chat' },
  Campaigns: { icon: 'megaphone' },
  'Email Campaigns': { icon: 'mail', label: 'Email campaigns' },
  Contacts: { icon: 'users' },
  Templates: { icon: 'file' },
  'Document Intelligence': { icon: 'clipboard', label: 'BOQ & quotations' },
  'Image Extractor': { icon: 'image', label: 'Image extractor' },
  'Submitted Forms': { icon: 'receipt', label: 'Submitted forms' },
  'Proforma Maker': { icon: 'invoice' },
  Storage: { icon: 'layers' },
  'Production Management': { icon: 'layers' },
  Orders: { icon: 'receipt' },
  Factory: { icon: 'layers' },
  'Ask AI': { icon: 'sparkles' },
  'Knowledge Base': { icon: 'book', label: 'Knowledge base' },
  'WhatsApp Connection': { icon: 'phone', label: 'WhatsApp connection' },
  Settings: { icon: 'sliders' },
  'Team & access': { icon: 'shield' },
}

const navLabel = (view) => NAV_META[view]?.label || view
const navGroupOf = (view) => NAV_GROUPS.find((group) => group.items.includes(view))?.title || ''
const YEAR = new Date().getFullYear()

const Panel = ({ title, note, children }) => (
  <section className="panel">
    <div className="panel-header">
      <h2>{title}</h2>
      {note && <span className="file-note">{note}</span>}
    </div>
    {children}
  </section>
)

const Stats = ({ items }) => (
  <div className="stats-grid">
    {items.map(([label, value, tone]) => (
      <article className={`stat-card ${tone || 'blue'}`} key={label}>
        <span>{label}</span>
        <strong>{value}</strong>
      </article>
    ))}
  </div>
)

const SampleTable = ({ columns, rows }) => (
  <div className="campaign-table-wrap">
    <table>
      <thead>
        <tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index}>
            {row.map((cell, cellIndex) => <td key={cellIndex} data-label={columns[cellIndex]}>{cell}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
)

const DisabledButton = ({ children, tone = 'secondary', icon }) => (
  <button type="button" className={`${tone}-btn`} disabled>
    {icon && <Icon name={icon} size={15} />} {children}
  </button>
)

const MaskedField = ({ label, value }) => (
  <label className="form-label">
    {label}
    <input value={value} readOnly disabled />
  </label>
)

const status = (text, tone = 'running') => <span className={`campaign-status ${tone}`}>{text}</span>

function DashboardView() {
  return (
    <>
      <Stats items={[
        ['Messages sent', '1,240', 'green'],
        ['Delivered', '1,198', 'blue'],
        ['Replies', '86', 'violet'],
        ['Failed', '12', 'amber'],
      ]} />
      <div className="analytics-grid">
        <Panel title="Recent conversations" note="Sample data">
          <ul className="activity-list">
            {[
              ['Customer ••• 01', 'Asked about pipe sizes and delivery time', 'Needs you'],
              ['Customer ••• 02', 'Requested a sample quotation', 'AI replying'],
              ['Customer ••• 03', 'Shared a delivery location', 'AI replying'],
            ].map(([name, text, tag]) => (
              <li key={name}>
                <span className="activity-icon"><Icon name="chat" size={16} /></span>
                <div className="activity-text"><strong>{name}</strong><small>{text}</small></div>
                <span className="tag muted">{tag}</span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Campaign activity" note="Masked">
          <SampleTable
            columns={['Campaign', 'Status', 'Sent']}
            rows={[
              ['Sample campaign A', status('completed'), '420'],
              ['Sample campaign B', status('running'), '180'],
              ['Sample campaign C', status('queued', 'stopped'), '0'],
            ]}
          />
        </Panel>
      </div>
    </>
  )
}

function WhatsAppConnectionView() {
  return (
    <>
      <Panel title="WhatsApp Web" note="View-only">
        <div className="field-stack">
          <p className="muted-copy">The portal supports QR-based WhatsApp Web linking and the official WhatsApp Business API. Connection controls are disabled in this preview.</p>
          <div className="button-row">
            <DisabledButton tone="primary" icon="qr">Connect with QR</DisabledButton>
            <DisabledButton icon="refresh">Refresh QR</DisabledButton>
          </div>
          <div className="notice info">QR code and phone number are hidden in the public preview.</div>
        </div>
      </Panel>
      <Panel title="Business API" note="Confidential values masked">
        <div className="settings-grid">
          <MaskedField label="Phone number ID" value="••••••••••••" />
          <MaskedField label="Access token" value="••••••••••••••••" />
        </div>
      </Panel>
    </>
  )
}

function InboxView() {
  return (
    <div className="analytics-grid">
      <Panel title="Conversations" note="Masked">
        <ul className="activity-list">
          {['Customer ••• 01', 'Customer ••• 02', 'Customer ••• 03', 'Customer ••• 04'].map((name, index) => (
            <li key={name}>
              <span className="activity-icon"><Icon name="chat" size={16} /></span>
              <div className="activity-text"><strong>{name}</strong><small>{index === 0 ? 'Latest message preview hidden' : 'Sample conversation'}</small></div>
            </li>
          ))}
        </ul>
      </Panel>
      <section className="panel chat-panel">
        <div className="chat-header">
          <div><h2>Customer ••• 01</h2><small>+91 98••• •••10 · sample thread</small></div>
          {status('AI replying')}
        </div>
        <div className="chat-scroll">
          <div className="chat-message inbound"><p>Do you have this pipe size available?</p><small>Customer</small></div>
          <div className="chat-message outbound"><p>Yes — our team can share specifications and availability. How many pieces do you need?</p><small>AI assistant</small></div>
        </div>
        <div className="chat-controls">
          <DisabledButton>Pause AI</DisabledButton>
          <DisabledButton>Take Over</DisabledButton>
          <DisabledButton>Mark Resolved</DisabledButton>
          <DisabledButton>Copilot brief</DisabledButton>
        </div>
        <div className="reply-form">
          <textarea placeholder="Replying is disabled in the view-only preview" readOnly disabled />
          <DisabledButton tone="primary">Send Reply</DisabledButton>
        </div>
      </section>
    </div>
  )
}

function CampaignsView() {
  return (
    <>
      <div className="button-row">
        <DisabledButton tone="primary" icon="plus">New campaign</DisabledButton>
        <DisabledButton icon="upload">Upload Excel</DisabledButton>
      </div>
      <Panel title="Campaigns" note="Sample records">
        <SampleTable
          columns={['Campaign', 'Status', 'Contacts', 'Sent', 'Failed']}
          rows={[
            ['Sample campaign A', status('completed'), '450', '438', '12'],
            ['Sample campaign B', status('running'), '320', '180', '0'],
            ['Sample campaign C', status('paused', 'stopped'), '120', '60', '1'],
          ]}
        />
      </Panel>
      <Panel title="Campaign preview" note="Masked">
        <div className="preview-list">
          <article className="message-preview">
            <strong>Customer ••• 01</strong>
            <small>+91 98••• •••10</small>
            <p>Hello Customer ••• 01, sharing the latest product details from our team.</p>
          </article>
          <article className="message-preview">
            <strong>Customer ••• 02</strong>
            <small>+91 97••• •••42</small>
            <p>Hello Customer ••• 02, following up on your requirement.</p>
          </article>
        </div>
      </Panel>
    </>
  )
}

function ContactsView() {
  return (
    <>
      <Stats items={[['Total contacts', '2,480', 'green'], ['Opted in', '2,140', 'blue'], ['Opted out', '86', 'amber']]} />
      <Panel title="Contacts" note="Names, numbers and emails masked">
        <SampleTable
          columns={['Name', 'Phone', 'Email', 'Company', 'Consent']}
          rows={[
            ['Customer ••• 01', '+91 98••• •••10', 'c•••01@example.com', 'Sample Industries', status('Opted in')],
            ['Customer ••• 02', '+91 97••• •••42', 'c•••02@example.com', 'Demo Traders', status('Opted in')],
            ['Customer ••• 03', '+91 99••• •••08', 'c•••03@example.com', '—', status('Opted out', 'stopped')],
          ]}
        />
        <div className="button-row">
          <DisabledButton tone="primary" icon="plus">Add contact</DisabledButton>
          <DisabledButton icon="upload">Import contacts</DisabledButton>
        </div>
      </Panel>
    </>
  )
}

function TemplatesView() {
  return (
    <>
      <Panel title="Message templates" note="Sample only">
        <SampleTable
          columns={['Name', 'Sample message', 'Updated']}
          rows={[
            ['Product inquiry', 'Hi {{name}}, thanks for reaching out about {{product}}.', '—'],
            ['Follow-up', 'Hello {{name}}, checking in on your requirement.', '—'],
            ['Re-engagement', 'Hi {{name}}, sharing our latest availability.', '—'],
          ]}
        />
      </Panel>
      <Panel title="New template" note="Editing disabled">
        <div className="form-stack">
          <MaskedField label="Name" value="Sample template" />
          <label className="form-label">Content<textarea value="Hi {{name}}, this is a sample message." readOnly disabled /></label>
          <DisabledButton tone="primary">Create template</DisabledButton>
        </div>
      </Panel>
    </>
  )
}

function KnowledgeBaseView() {
  return (
    <>
      <Panel title="Knowledge documents" note="Confidential documents hidden">
        <SampleTable
          columns={['Document', 'Category', 'Status']}
          rows={[
            ['Product catalogue — sample', 'Products', status('Ready')],
            ['Price policy — hidden', 'Pricing', status('Hidden')],
            ['Delivery FAQ — sample', 'Policies', status('Ready')],
          ]}
        />
      </Panel>
      <Panel title="Add knowledge" note="Disabled">
        <div className="form-stack">
          <MaskedField label="Document name" value="Sample document" />
          <label className="form-label">Content<textarea value="Confidential knowledge content is not shown in the public preview." readOnly disabled /></label>
          <DisabledButton tone="primary" icon="upload">Upload document</DisabledButton>
        </div>
      </Panel>
    </>
  )
}

function AnalyticsView() {
  const days = [42, 58, 35, 72, 64, 80, 55]
  const labels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
  return (
    <>
      <Stats items={[
        ['Active contacts', '2,480', 'green'],
        ['Open conversations', '38', 'blue'],
        ['Inbound messages', '640', 'blue'],
        ['Outbound messages', '1,120', 'violet'],
        ['Campaign replies', '86', 'green'],
        ['Campaign opt-outs', '14', 'amber'],
      ]} />
      <Panel title="Message trend" note="Sample · last 7 days">
        <div className="trend-chart" aria-label="Sample message trend">
          {days.map((value, index) => (
            <div className="trend-day" key={labels[index]}>
              <div className="trend-bars">
                <i className="inbound-bar" style={{ height: `${value}%` }} />
                <i className="outbound-bar" style={{ height: `${Math.min(100, value + 18)}%` }} />
              </div>
              <small>{labels[index]}</small>
              <span>{value} / {Math.min(100, value + 18)}</span>
            </div>
          ))}
        </div>
        <div className="chart-legend"><span><i className="inbound-bar" /> Inbound</span><span><i className="outbound-bar" /> Outbound</span></div>
      </Panel>
    </>
  )
}

function EmailCampaignsView() {
  return (
    <>
      <Panel title="Email campaigns" note="Masked recipients">
        <SampleTable
          columns={['Campaign', 'Status', 'Recipients', 'Sent', 'Opened']}
          rows={[
            ['Sample email campaign A', status('completed'), '500', '500', '214'],
            ['Sample email campaign B', status('running'), '350', '120', '—'],
          ]}
        />
      </Panel>
      <Panel title="Compose email" note="Editing disabled">
        <div className="form-stack">
          <MaskedField label="Subject" value="Sample email subject" />
          <label className="form-label">Message<textarea value="Sample email body. Recipient details are hidden in the public preview." readOnly disabled /></label>
          <div className="button-row">
            <DisabledButton tone="primary" icon="send">Send campaign</DisabledButton>
            <DisabledButton icon="mail">Send a test to me</DisabledButton>
          </div>
        </div>
      </Panel>
    </>
  )
}

function DocumentIntelligenceView() {
  return (
    <>
      <Panel title="BOQ & quotations" note="Sample document">
        <p className="muted-copy">Upload a BOQ or quotation PDF/image, extract line items with AI, review the rows, and generate a quotation. Upload and editing are disabled in this preview.</p>
        <div className="button-row">
          <DisabledButton tone="primary" icon="upload">Upload document</DisabledButton>
          <DisabledButton icon="download">Export</DisabledButton>
        </div>
      </Panel>
      <Panel title="Sample BOQ" note="Descriptions, quantities and rates masked">
        <SampleTable
          columns={['Item', 'Description', 'Qty', 'Rate', 'Amount']}
          rows={[
            ['1', 'Sample pipe item A', '500', '₹ •••••', '₹ •••••••'],
            ['2', 'Sample fitting item B', '120', '₹ ••••', '₹ ••••••'],
            ['3', 'Sample coupler item C', '250', '₹ ••••', '₹ ••••••'],
          ]}
        />
      </Panel>
    </>
  )
}

function ImageExtractorView() {
  return (
    <>
      <Panel title="Image extractor" note="Sample scan result">
        <p className="muted-copy">Upload a business card, product photo or document and extract structured contact or product details. Upload is disabled here.</p>
        <div className="button-row"><DisabledButton tone="primary" icon="upload">Upload image</DisabledButton></div>
      </Panel>
      <Panel title="Extracted fields" note="Confidential values hidden">
        <div className="settings-grid">
          <MaskedField label="Name" value="Customer •••" />
          <MaskedField label="Company" value="Sample Industries" />
          <MaskedField label="Phone" value="+91 98••• •••10" />
          <MaskedField label="Email" value="c•••@example.com" />
        </div>
      </Panel>
    </>
  )
}

function SubmittedFormsView() {
  return (
    <>
      <Stats items={[['Vendor KYC forms', '18', 'green'], ['Technician registrations', '42', 'blue'], ['Employee registrations', '12', 'violet']]} />
      <Panel title="Recent submissions" note="Personal data masked">
        <SampleTable
          columns={['Type', 'Reference', 'Name', 'Status']}
          rows={[
            ['Vendor KYC', 'VK-••••1', 'Sample Vendor •••', status('Pending')],
            ['Technician', 'TR-••••2', 'Sample Technician •••', status('Approved')],
            ['Employee', 'ER-••••3', 'Sample Employee •••', status('Pending', 'stopped')],
          ]}
        />
      </Panel>
    </>
  )
}

function ProductionManagementView() {
  return (
    <>
      <Panel title="Production queue" note="Parties and quantities masked">
        <SampleTable
          columns={['Party', 'Item', 'Required', 'Ready', 'Status']}
          rows={[
            ['Party ••• A', 'Sample pipe size A', '1,200', '800', status('In production')],
            ['Party ••• B', 'Sample pipe size B', '640', '640', status('Ready')],
            ['Party ••• C', 'Sample fitting C', '300', '0', status('Queued', 'stopped')],
          ]}
        />
      </Panel>
      <div className="button-row">
        <DisabledButton tone="primary" icon="plus">Add production entry</DisabledButton>
        <DisabledButton icon="download">Export</DisabledButton>
      </div>
    </>
  )
}

function OrdersView() {
  return (
    <>
      <Panel title="Customer pipe orders" note="Customer details masked">
        <SampleTable
          columns={['Reference', 'Customer', 'Mobile', 'Location', 'Status']}
          rows={[
            ['CPO-••••1', 'Customer ••• 01', '+91 98••• •••10', 'Sample City', status('Received')],
            ['CPO-••••2', 'Customer ••• 02', '+91 97••• •••42', 'Sample City', status('Approved')],
          ]}
        />
      </Panel>
      <div className="button-row">
        <DisabledButton tone="primary">Approve order</DisabledButton>
        <DisabledButton icon="download">Export Excel</DisabledButton>
      </div>
    </>
  )
}

function FactoryView() {
  const tabs = ['Overview', 'Roster', 'Attendance', 'Production', 'Allocations', 'Reports']
  return (
    <>
      <Panel title="Factory ERP" note="Static module preview">
        <p className="muted-copy">Modules included in the portal: roster import, employee masters, attendance live board and corrections, production sheets, machine allocations, and reports. All records below are masked samples.</p>
        <div className="button-row">
          {tabs.map((tab, index) => <span key={tab} className={`tag${index === 0 ? '' : ' muted'}`}>{tab}</span>)}
        </div>
      </Panel>
      <Stats items={[['Employees', '•••', 'green'], ['Machines', '•••', 'blue'], ['Production sheets', '•••', 'violet'], ['Attendance today', '•••', 'amber']]} />
      <Panel title="Sample roster" note="Names masked">
        <SampleTable
          columns={['Employee code', 'Name', 'Department', 'Shift', 'Status']}
          rows={[
            ['EMP-•••1', 'Employee •••', 'Production', 'First', status('Active')],
            ['EMP-•••2', 'Employee •••', 'Quality', 'Second', status('Active')],
            ['EMP-•••3', 'Employee •••', 'Maintenance', 'General', status('On leave', 'stopped')],
          ]}
        />
      </Panel>
    </>
  )
}

function ProformaMakerView() {
  return (
    <>
      <Panel title="Proforma invoice" note="Sample · customer and amounts masked">
        <SampleTable
          columns={['Item', 'Description', 'Qty', 'Rate', 'Amount']}
          rows={[
            ['1', 'Sample product A', '100', '₹ ••••', '₹ ••••••'],
            ['2', 'Sample product B', '50', '₹ ••••', '₹ •••••'],
          ]}
        />
        <div className="field-panel">
          <strong>Total: ₹ •••••••</strong>
          <p className="muted-copy">Customer name, address, GSTIN and bank details are hidden in this preview.</p>
        </div>
      </Panel>
      <div className="button-row">
        <DisabledButton tone="primary" icon="plus">New invoice</DisabledButton>
        <DisabledButton icon="download">Download PDF</DisabledButton>
        <DisabledButton icon="file">Export Excel</DisabledButton>
      </div>
    </>
  )
}

function AskAiView() {
  return (
    <section className="panel chat-panel">
      <div className="chat-header">
        <div><h2>Ask AI</h2><small>Answers are limited to your knowledge base</small></div>
      </div>
      <div className="chat-scroll">
        <div className="chat-row chat-row-user"><div className="chat-bubble chat-bubble-user">Show me the sample product details.</div></div>
        <div className="chat-row chat-row-assistant">
          <div className="chat-bubble chat-bubble-assistant">
            <div className="chat-text">This is a sample answer. In the live portal, answers are generated from your uploaded knowledge documents, and confidential details stay private.</div>
            <div className="chat-sources"><span className="tag muted">Sample source •••</span></div>
          </div>
        </div>
      </div>
      <div className="chat-input-row">
        <input placeholder="Ask AI is disabled in the view-only preview" readOnly disabled />
        <DisabledButton tone="primary" icon="send">Send</DisabledButton>
      </div>
    </section>
  )
}

function TeamAccessView() {
  return (
    <>
      <div className="notice info">Real emails, account IDs and access settings are hidden in this preview.</div>
      <Panel title="Registered accounts" note="Sample · emails masked">
        <SampleTable
          columns={['Email', 'Access', 'Last sign-in', 'Actions']}
          rows={[
            ['o•••@example.com', status('Super admin'), '—', <DisabledButton key="edit">Edit</DisabledButton>],
            ['t•••@example.com', status('WhatsApp · Settings'), '—', <DisabledButton key="edit">Edit</DisabledButton>],
            ['n•••@example.com', status('No access', 'stopped'), '—', <DisabledButton key="edit">Edit</DisabledButton>],
          ]}
        />
      </Panel>
      <Panel title="Give access" note="Disabled">
        <div className="settings-grid">
          <MaskedField label="Registered email" value="name@example.com" />
          <MaskedField label="Areas" value="Sample areas hidden" />
        </div>
        <div className="button-row"><DisabledButton tone="primary">Give access</DisabledButton></div>
      </Panel>
    </>
  )
}

function StorageView() {
  return (
    <>
      <Stats items={[['Total files', '••••', 'green'], ['Used space', '••••••', 'blue'], ['Archives', '•••', 'violet']]} />
      <Panel title="Storage files" note="File names masked">
        <SampleTable
          columns={['File', 'Bucket', 'Size', 'Status']}
          rows={[
            ['file-••••.pdf', 'documents', '•••• KB', status('Active')],
            ['image-••••.jpg', 'campaign-media', '•••• KB', status('Archived')],
          ]}
        />
        <div className="button-row">
          <DisabledButton tone="primary" icon="upload">Upload</DisabledButton>
          <DisabledButton icon="download">Download</DisabledButton>
        </div>
      </Panel>
    </>
  )
}

function SettingsView() {
  return (
    <>
      <Panel title="AI assistant" note="Keys and values hidden">
        <div className="settings-grid">
          <MaskedField label="API key" value="••••••••••••" />
          <MaskedField label="Base URL" value="https://••••••••••••" />
          <MaskedField label="Model" value="••••••••" />
        </div>
      </Panel>
      <Panel title="Email sending" note="Credentials hidden">
        <div className="settings-grid">
          <MaskedField label="Provider" value="••••••••" />
          <MaskedField label="API key" value="••••••••••••" />
          <MaskedField label="Sender email" value="s•••@example.com" />
        </div>
      </Panel>
      <Panel title="Business information" note="Masked">
        <div className="settings-grid">
          <MaskedField label="Business name" value="Sample Business" />
          <MaskedField label="Company GSTIN" value="•••••••••••••••" />
          <MaskedField label="Company phone" value="+91 98••• •••10" />
          <MaskedField label="Company email" value="c•••@example.com" />
          <MaskedField label="Bank details" value="••••••••••••••••••••" />
        </div>
      </Panel>
      <div className="button-row"><DisabledButton tone="primary">Save settings</DisabledButton></div>
    </>
  )
}

const VIEWS = {
  Dashboard: DashboardView,
  'WhatsApp Connection': WhatsAppConnectionView,
  Inbox: InboxView,
  Campaigns: CampaignsView,
  Contacts: ContactsView,
  Templates: TemplatesView,
  'Knowledge Base': KnowledgeBaseView,
  Analytics: AnalyticsView,
  'Email Campaigns': EmailCampaignsView,
  'Document Intelligence': DocumentIntelligenceView,
  'Image Extractor': ImageExtractorView,
  'Submitted Forms': SubmittedFormsView,
  'Production Management': ProductionManagementView,
  Orders: OrdersView,
  Factory: FactoryView,
  'Proforma Maker': ProformaMakerView,
  'Ask AI': AskAiView,
  'Team & access': TeamAccessView,
  Storage: StorageView,
  Settings: SettingsView,
}

export default function DemoPortal() {
  const [activeView, setActiveView] = useState('Dashboard')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const View = VIEWS[activeView] || DashboardView
  const selectView = (view) => {
    setActiveView(view)
    setDrawerOpen(false)
  }

  return (
    <div className={`app-shell${drawerOpen ? ' drawer-open' : ''}`}>
      <header className="mobile-topbar">
        <button type="button" className="hamburger-btn" aria-label="Open demo navigation" aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)}>
          <Icon name="menu" />
        </button>
        <span className="mobile-brand"><BrandLogo variant="mark" height={26} decorative /><span className="mobile-brand-title">View-only demo</span></span>
        <ThemeToggle />
      </header>
      <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} />
      <aside className="sidebar" aria-label="Demo navigation">
        <button type="button" className="icon-btn drawer-close" aria-label="Close navigation" onClick={() => setDrawerOpen(false)}><Icon name="close" /></button>
        <div className="sidebar-brand">
          <div className="sidebar-brand-text brand-full">
            <BrandLogo height={34} />
            <span className="sidebar-product">View-only preview</span>
          </div>
          <span className="brand-mark-only"><BrandLogo variant="mark" height={32} /></span>
        </div>
        <nav className="sidebar-nav" aria-label="Portal sections">
          {NAV_GROUPS.map((group) => (
            <div className="nav-group" key={group.title}>
              <p className="nav-group-title">{group.title}</p>
              {group.items.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={item === activeView ? 'nav-item active' : 'nav-item'}
                  aria-current={item === activeView ? 'page' : undefined}
                  onClick={() => selectView(item)}
                  title={navLabel(item)}
                >
                  <Icon name={NAV_META[item]?.icon} />
                  <span className="nav-label">{navLabel(item)}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          <p className="team-company-chip" title="No real account or data is connected to this preview">
            View-only demo
            <strong>Sample data · masked</strong>
          </p>
          <div className="user-chip" title="View-only demo viewer">
            <span className="user-avatar" aria-hidden="true"><Icon name="eye" size={16} /></span>
            <span className="user-chip-text"><strong>Demo viewer</strong><span className="user-chip-email">No access</span></span>
          </div>
        </div>
      </aside>

      <div className="content-wrapper">
        <header className="topbar">
          <div className="topbar-title">
            <p className="eyebrow">{navGroupOf(activeView)} · Demo</p>
            <h1>{navLabel(activeView)}</h1>
          </div>
          <div className="topbar-actions">
            <span className="conn-chip conn-warn"><Icon name="lock" size={14} /> View only</span>
            <ThemeToggle />
          </div>
        </header>

        <main className="main-panel" id="main-content">
          <div className="page">
            <div className="notice warning demo-notice" role="status">
              <Icon name="lock" size={16} />
              <div>
                <strong>View-only public preview.</strong> Every module is shown with fictional or masked data. Actions, editing, uploads and sign-in are disabled, and no real account or database is connected.
              </div>
            </div>
            <div className="view-workspace">
              <div>
                <p className="eyebrow">{navGroupOf(activeView)}</p>
                <h2>{navLabel(activeView)}</h2>
                <p className="muted-copy">Read-only preview — all confidential information is hidden or replaced with sample values.</p>
              </div>
              <View />
            </div>
          </div>
          <footer className="page-footer">© {YEAR} Sudarshan Pipes &amp; Fittings · View-only demo</footer>
        </main>
      </div>
    </div>
  )
}
