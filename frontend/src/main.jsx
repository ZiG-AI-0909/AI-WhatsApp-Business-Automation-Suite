import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import DemoPortal from './DemoPortal.jsx'

// Public view-only preview: /demo (path) or #/demo (hash). Rendered outside
// App so it never starts auth, API calls, sockets or data loading.
const demoRoute = window.location.pathname.replace(/\/+$/, '') === '/demo'
  || window.location.hash.replace(/^#/, '').split('?')[0].replace(/\/+$/, '') === '/demo'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {demoRoute ? <DemoPortal /> : <App />}
  </StrictMode>,
)
