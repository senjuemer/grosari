import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BrowserMultiFormatReader } from '@zxing/browser'
import { BarcodeFormat, DecodeHintType } from '@zxing/library'
import {
  ArrowLeft,
  Camera,
  CameraOff,
  CheckCircle2,
  LoaderCircle,
  RefreshCw,
  Send,
  Smartphone,
  Wifi,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { getStoreCatalog } from '../database/localDb'
import { formatPeso } from '../utils/currency'
import { fetchScannerCatalog, sendPhoneScan } from '../services/scannerRelay'

const SCAN_COOLDOWN_MS = 2000

const ZXING_HINTS = new Map([
  [DecodeHintType.TRY_HARDER, true],
  [DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.UPC_A,
    BarcodeFormat.UPC_E,
    BarcodeFormat.CODE_128,
    BarcodeFormat.CODE_39,
    BarcodeFormat.ITF,
    BarcodeFormat.QR_CODE,
  ]],
])

function normalizeLoose(value) {
  const trimmed = String(value ?? '').trim().toLowerCase()
  const stripped = trimmed.replace(/^0+/, '')
  return stripped || trimmed
}

function findCatalogMatch(catalog, rawCode) {
  const trimmed = String(rawCode ?? '').trim()
  const lower = trimmed.toLowerCase()
  const loose = normalizeLoose(trimmed)

  const exact = catalog.find(
    (item) =>
      String(item.barcode || '').trim() === trimmed ||
      (item.sku && String(item.sku).trim().toLowerCase() === lower) ||
      String(item.id || '').trim() === trimmed,
  )
  if (exact) return exact

  if (loose.length >= 6) {
    return (
      catalog.find(
        (item) =>
          (item.barcode && normalizeLoose(item.barcode) === loose) ||
          (item.sku && normalizeLoose(item.sku) === loose),
      ) || null
    )
  }

  return null
}

async function openCameraStream() {
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    })
  } catch (err) {
    if (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError') {
      return navigator.mediaDevices.getUserMedia({
        video: true,
        audio: false,
      })
    }
    throw err
  }
}

export default function PhoneScanner() {
  const { user, getAccessToken } = useAuth()
  const [manualCode, setManualCode] = useState('')
  const [catalog, setCatalog] = useState([])
  const [loadingCatalog, setLoadingCatalog] = useState(true)
  const [sending, setSending] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const [error, setError] = useState('')
  const [recentScans, setRecentScans] = useState([])
  const [cameraActive, setCameraActive] = useState(false)
  const [cameraStatus, setCameraStatus] = useState(() =>
    typeof window !== 'undefined' && !window.isSecureContext ? 'HTTPS Required' : 'Starting…',
  )
  const [cameraMessage, setCameraMessage] = useState('')

  const mountedRef = useRef(true)
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const zxingControlsRef = useRef(null)
  const rafRef = useRef(null)
  const lastScanRef = useRef({ code: '', at: 0 })
  const catalogRef = useRef(catalog)
  catalogRef.current = catalog

  const loadCatalog = useCallback(async () => {
    if (!user?.storeId) {
      setCatalog([])
      setLoadingCatalog(false)
      return
    }
    setLoadingCatalog(true)
    try {
      const data = await fetchScannerCatalog({ storeId: user.storeId, getAccessToken })
      if (mountedRef.current) {
        setCatalog(Array.isArray(data?.products) ? data.products : [])
      }
    } catch {
      try {
        const local = await getStoreCatalog(user)
        if (mountedRef.current) {
          setCatalog(local.map((p) => ({
            id: p.id,
            name: p.name,
            sku: p.sku || '',
            barcode: p.barcode || '',
            priceCentavos: p.units?.[0]?.priceCentavos ?? 0,
            stockBase: Number(p.stockBase || 0),
            baseUnit: p.baseUnit || 'pc',
            category: p.category || '',
          })))
        }
      } catch {
        /* keep previous catalog */
      }
    } finally {
      if (mountedRef.current) setLoadingCatalog(false)
    }
  }, [user, getAccessToken])

  useEffect(() => {
    void loadCatalog()
  }, [loadCatalog])

  const stopCamera = useCallback((nextStatus = 'Camera Ready') => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    zxingControlsRef.current?.stop()
    zxingControlsRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    if (videoRef.current) {
      if (typeof videoRef.current.pause === 'function') {
        try { videoRef.current.pause() } catch { /* ignore */ }
      }
      videoRef.current.srcObject = null
    }
    if (mountedRef.current) {
      setCameraActive(false)
      if (typeof nextStatus === 'string') {
        setCameraStatus(nextStatus)
      }
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      stopCamera(null)
    }
  }, [stopCamera])

  const submitScan = useCallback(async (rawCode, matched = null) => {
    const code = String(rawCode ?? '').trim()
    if (!code || !user?.storeId) return

    const now = Date.now()
    if (lastScanRef.current.code === code && now - lastScanRef.current.at < SCAN_COOLDOWN_MS) {
      return
    }
    lastScanRef.current = { code, at: now }

    const localMatch = matched || findCatalogMatch(catalogRef.current, code)
    setError('')
    setSending(true)
    try {
      const result = await sendPhoneScan({
        storeId: user.storeId,
        barcode: code,
        getAccessToken,
      })
      if (!mountedRef.current) return
      const resolvedProduct = result?.matchedProduct || localMatch
      const label = resolvedProduct?.name
        ? `Added to POS Cart: ${resolvedProduct.name} (${formatPeso(resolvedProduct.priceCentavos || 0)})`
        : `Sent Barcode ${code} to Store Relay`

      setFeedback({
        id: result?.event?.scanId || `${now}`,
        text: label,
        code,
        matchedName: resolvedProduct?.name || null,
        connectedDisplays: result?.connectedDisplays ?? 0,
      })
      setRecentScans((prev) => [
        {
          id: result?.event?.scanId || `${now}`,
          code,
          name: resolvedProduct?.name || null,
          at: new Date().toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit', second: '2-digit' }),
        },
        ...prev,
      ].slice(0, 8))
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(60)
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err?.message || 'Could not reach store scanner relay. Check connection.')
      }
    } finally {
      if (mountedRef.current) setSending(false)
    }
  }, [user, getAccessToken])

  const startCamera = useCallback(async () => {
    setError('')
    setCameraMessage('')

    if (!window.isSecureContext) {
      setCameraStatus('HTTPS Required')
      setCameraMessage('HTTPS is required for camera access. Open this app over HTTPS and allow camera access.')
      return
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraStatus('Camera Unavailable')
      setCameraMessage('Camera access is not supported in this browser. Use manual barcode entry below.')
      return
    }

    stopCamera('Starting…')
    try {
      const stream = await openCameraStream()
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      streamRef.current = stream
      const video = videoRef.current
      if (!video) {
        stopCamera('Camera Ready')
        return
      }
      video.srcObject = stream
      await video.play()
      if (!mountedRef.current) {
        stopCamera(null)
        return
      }
      setCameraActive(true)
      setCameraStatus('Camera Active')

      let startedNativeDetector = false
      if ('BarcodeDetector' in window) {
        try {
          const detector = new window.BarcodeDetector({
            formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'],
          })
          startedNativeDetector = true
          const scanFrame = async () => {
            if (!mountedRef.current || !streamRef.current || !videoRef.current) return
            try {
              if (videoRef.current.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
                const detected = await detector.detect(videoRef.current)
                if (detected?.length && detected[0]?.rawValue) {
                  void submitScan(detected[0].rawValue)
                }
              }
            } catch {
              /* ignore transient detection errors */
            }
            if (mountedRef.current && streamRef.current) {
              rafRef.current = requestAnimationFrame(scanFrame)
            }
          }
          rafRef.current = requestAnimationFrame(scanFrame)
        } catch {
          startedNativeDetector = false
        }
      }

      if (!startedNativeDetector) {
        const reader = new BrowserMultiFormatReader(ZXING_HINTS, { delayBetweenScanAttempts: 250 })
        const controls = await reader.decodeFromVideoElement(video, (result) => {
          if (result?.getText?.()) {
            void submitScan(result.getText())
          }
        })
        if (!mountedRef.current) {
          controls?.stop()
          stopCamera(null)
          return
        }
        zxingControlsRef.current = controls
      }
    } catch (err) {
      if (!mountedRef.current) return
      const name = err?.name || ''
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        stopCamera('Permission Denied')
        setCameraMessage('Camera permission was denied. Allow camera access in browser settings, then tap Start / Retry Camera.')
      } else if (name === 'NotReadableError') {
        stopCamera('Camera Busy')
        setCameraMessage('Camera is currently in use by another app. Close other camera apps and tap Start / Retry Camera.')
      } else if (name === 'SecurityError') {
        stopCamera('HTTPS Required')
        setCameraMessage('HTTPS is required for camera access.')
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        stopCamera('No Camera Found')
        setCameraMessage('No camera was detected on this device. Use manual barcode entry or tap a product below.')
      } else {
        stopCamera('Camera Error')
        setCameraMessage(err?.message || 'Could not start camera. Tap Start / Retry Camera or use manual barcode entry below.')
      }
    }
  }, [stopCamera, submitScan])

  useEffect(() => {
    if (window.isSecureContext) {
      void startCamera()
    }
  }, [startCamera])

  const filteredCatalog = useMemo(() => {
    const q = manualCode.trim().toLowerCase()
    if (!q) return catalog.slice(0, 12)
    return catalog
      .filter((item) => `${item.name} ${item.barcode} ${item.sku} ${item.category}`.toLowerCase().includes(q))
      .slice(0, 12)
  }, [catalog, manualCode])

  const handleManualSubmit = async (event) => {
    event.preventDefault()
    const code = manualCode.trim()
    if (!code || sending) return
    await submitScan(code)
    setManualCode('')
  }

  const statusTone = cameraStatus === 'Camera Active'
    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
    : cameraStatus === 'Starting…' || cameraStatus === 'Camera Ready'
      ? 'border-slate-200 bg-slate-100 text-slate-700'
      : 'border-amber-200 bg-amber-50 text-amber-900'

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-lg items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Link
              to="/pos"
              aria-label="Back to Point of Sale"
              className="grid h-11 w-11 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
            >
              <ArrowLeft size={18} />
            </Link>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold text-slate-900">Phone Scanner</h1>
              <p className="truncate text-[11px] text-slate-500">{user?.storeName || 'Store Barcode Relay'}</p>
            </div>
          </div>
          <span className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-200 bg-emerald-50 px-2.5 text-[11px] font-semibold text-emerald-800">
            <Wifi size={12} className="text-emerald-700" />
            Store Relay
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-lg space-y-4 p-4 pb-10">
        {feedback && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-950"
          >
            <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-emerald-700" />
            <div className="min-w-0 flex-1">
              <p className="font-bold">{feedback.text}</p>
              <p className="mt-0.5 text-xs text-emerald-800">
                Code: <span className="font-mono font-semibold">{feedback.code}</span>
                {feedback.connectedDisplays > 0
                  ? ` · Delivered to ${feedback.connectedDisplays} desktop display${feedback.connectedDisplays === 1 ? '' : 's'}`
                  : ' · Sent to store relay'}
              </p>
            </div>
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs font-semibold text-rose-800">
            {error}
          </div>
        )}

        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-slate-900">Camera Scanner</h2>
                <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusTone}`}>
                  {cameraStatus}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500">Auto-adds scanned retail barcodes to your store POS cart</p>
            </div>
            <div className="flex items-center gap-2">
              {cameraActive ? (
                <button
                  type="button"
                  onClick={() => stopCamera('Camera Ready')}
                  className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100"
                >
                  <CameraOff size={15} />
                  <span>Stop Camera</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-sari-700 px-3.5 text-xs font-semibold text-white transition hover:bg-sari-800"
                >
                  <Camera size={15} />
                  <span>Start / Retry Camera</span>
                </button>
              )}
            </div>
          </div>

          <div className={`relative mt-3 overflow-hidden rounded-xl bg-slate-900 ${cameraActive ? 'h-56' : 'h-0'}`}>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="h-56 w-full object-cover"
            />
          </div>

          {cameraMessage && (
            <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-900">
              {cameraMessage}
            </p>
          )}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center gap-2">
            <Smartphone size={16} className="text-sari-700" />
            <h2 className="text-sm font-bold text-slate-900">Manual Barcode / SKU Entry</h2>
          </div>
          <form onSubmit={handleManualSubmit} className="mt-3 flex gap-2">
            <input
              type="text"
              value={manualCode}
              onChange={(e) => setManualCode(e.target.value)}
              placeholder="Scan or type barcode / SKU…"
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3.5 text-base tabular-nums outline-none focus:border-sari-700 focus:ring-2 focus:ring-emerald-100 sm:text-sm"
            />
            <button
              type="submit"
              disabled={!manualCode.trim() || sending}
              className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-sari-700 px-4 text-xs font-semibold text-white transition hover:bg-sari-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
            >
              {sending ? <LoaderCircle size={15} className="animate-spin" /> : <Send size={15} />}
              <span>Send</span>
            </button>
          </form>
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Store Catalog</h2>
              <p className="text-[11px] text-slate-500">
                {loadingCatalog ? 'Syncing catalog…' : `${catalog.length} products · tap to send to POS cart`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadCatalog()}
              aria-label="Refresh catalog"
              className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50"
            >
              <RefreshCw size={16} className={loadingCatalog ? 'animate-spin text-sari-700' : ''} />
            </button>
          </div>

          <div className="mt-3 divide-y divide-slate-200/60">
            {filteredCatalog.length ? filteredCatalog.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-900">{item.name}</p>
                  <p className="truncate text-xs tabular-nums text-slate-500">
                    {item.barcode || item.sku || 'No barcode'} · {formatPeso(item.priceCentavos)} · {item.stockBase} {item.baseUnit}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={sending}
                  onClick={() => void submitScan(item.barcode || item.sku || item.id, item)}
                  className="inline-flex h-10 shrink-0 items-center gap-1 rounded-lg bg-emerald-50 px-3 text-xs font-semibold text-emerald-700 transition hover:bg-sari-700 hover:text-white disabled:opacity-50"
                >
                  <Send size={13} />
                  <span>Send</span>
                </button>
              </div>
            )) : (
              <p className="py-6 text-center text-xs text-slate-500">
                {catalog.length === 0 ? 'No active store products available.' : 'No matching catalog items.'}
              </p>
            )}
          </div>
        </section>

        {recentScans.length > 0 && (
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-sm font-bold text-slate-900">Recent Scans Sent</h2>
            <div className="mt-2 divide-y divide-slate-200/60 text-xs">
              {recentScans.map((entry) => (
                <div key={entry.id} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-slate-800">{entry.name || entry.code}</p>
                    <p className="tabular-nums text-slate-500">{entry.code}</p>
                  </div>
                  <span className="shrink-0 tabular-nums text-slate-400">{entry.at}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  )
}
