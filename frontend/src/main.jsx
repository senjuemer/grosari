import React, { useEffect, useState } from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { registerSW } from 'virtual:pwa-register'
import App from './App'
import ErrorBoundary from './components/common/ErrorBoundary'
import { AuthProvider } from './context/AuthContext'
import { POSProvider } from './context/POSContext'
import { previewConfig } from './config/previewConfig'
import './index.css'

let swRegistration = null
let swUpdateReady = false
let lastSwUpdateCheckAt = 0
let applyingSwUpdate = false

const updateSW = registerSW({
  immediate: false,
  onRegisteredSW(_swUrl, registration) {
    swRegistration = registration || null
    if (registration) {
      lastSwUpdateCheckAt = Date.now()
      void registration.update().catch(() => { })
    }
  },
  onNeedRefresh() {
    if (swUpdateReady) return
    swUpdateReady = true
    window.dispatchEvent(new CustomEvent('grosari:sw-update-available'))
  },
})

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && swRegistration && Date.now() - lastSwUpdateCheckAt >= 5 * 60_000) {
    lastSwUpdateCheckAt = Date.now()
    void swRegistration.update().catch(() => { })
  }
})

window.addEventListener('grosari:apply-sw-update', () => {
  if (swUpdateReady && !applyingSwUpdate) {
    applyingSwUpdate = true
    void updateSW(true)
  }
})

function SwUpdatePrompt() {
  const [available, setAvailable] = useState(() => swUpdateReady)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    const onAvailable = () => {
      setAvailable(true)
      setDismissed(false)
    }
    window.addEventListener('grosari:sw-update-available', onAvailable)
    return () => window.removeEventListener('grosari:sw-update-available', onAvailable)
  }, [])

  if (!available || dismissed) return null

  return (
    <aside
      role="status"
      aria-live="polite"
      className="fixed bottom-24 right-4 z-[65] flex max-w-xs items-center gap-3 rounded-2xl border border-emerald-200 bg-white px-4 py-3 text-xs shadow-xl lg:bottom-5"
    >
      <div className="min-w-0 flex-1">
        <p className="font-bold text-slate-900">App update ready</p>
        <p className="text-[11px] text-slate-500">Refresh between sales to apply.</p>
      </div>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        className="rounded-lg px-2 py-1 font-semibold text-slate-500 hover:bg-slate-100"
      >
        Later
      </button>
      <button
        type="button"
        onClick={() => window.dispatchEvent(new CustomEvent('grosari:apply-sw-update'))}
        className="rounded-lg bg-sari-700 px-3 py-1.5 font-bold text-white hover:bg-sari-800"
      >
        Refresh
      </button>
    </aside>
  )
}

const root = ReactDOM.createRoot(document.getElementById('root'))

if (previewConfig.previewEnabled && !previewConfig.safeToPreview) {
  root.render(<main className="grid min-h-dvh place-items-center bg-slate-50 p-6"><section className="max-w-lg rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm"><h1 className="text-xl font-black text-rose-900">Preview configuration blocked</h1><p className="mt-3 text-sm text-rose-800">This preview requires the approved TEST project and disabled hosted business operations.</p></section></main>)
} else {
  root.render(
    <React.StrictMode>
      <ErrorBoundary>
        <BrowserRouter>
          <AuthProvider>
            <POSProvider>
              <App />
              <SwUpdatePrompt />
            </POSProvider>
          </AuthProvider>
        </BrowserRouter>
      </ErrorBoundary>
    </React.StrictMode>,
  )
}
