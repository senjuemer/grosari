import { useCallback, useEffect, useRef, useState } from 'react'
import { ImageUp, Keyboard, LoaderCircle, RefreshCw, ScanLine, X } from 'lucide-react'
import {
  computeCanvasSharpness,
  createReceiptOcrSession,
  createReceiptStabilityTracker,
} from '../../utils/gcashReceipt'
import { enhanceOcrResult, scanReceiptScreenshotFile } from '../../utils/gcashReceiptParser'

const cameraErrors = {
  NotAllowedError: 'Allow camera access for this site in your browser settings.',
  NotFoundError: 'No camera was found on this device.',
  NotReadableError: 'The camera is already in use by another app.',
  OverconstrainedError: 'The rear camera could not meet the requested settings.',
  SecurityError: 'Camera access is blocked by browser security settings.',
}

const SCAN_INTERVAL_MS = 650
const MIN_SHARPNESS_SCORE = 2.0

export default function GcashReceiptScanner({ onDetected, onManualEntry, onClose, expectedTotalCentavos = null }) {
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const ocrSessionRef = useRef(null)
  const ocrInFlightRef = useRef(false)
  const trackerRef = useRef(createReceiptStabilityTracker({ requiredMatches: 2 }))
  const timerRef = useRef(null)
  const blurrySkipCountRef = useRef(0)
  const attemptCountRef = useRef(0)

  const [cameraError, setCameraError] = useState('')
  const [cameraReady, setCameraReady] = useState(false)
  const [uploadingScreenshot, setUploadingScreenshot] = useState(false)
  const [scanPhase, setScanPhase] = useState('starting') // starting | scanning | detected | error
  const [partialCandidate, setPartialCandidate] = useState(null)
  const [sessionNonce, setSessionNonce] = useState(0)

  const releaseResources = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    const video = videoRef.current
    if (video) {
      try {
        video.pause?.()
      } catch {
        /* ignore browsers/environments where pause is unsupported */
      }
      video.srcObject = null
    }
    const session = ocrSessionRef.current
    ocrSessionRef.current = null
    if (session) {
      void session.dispose().catch(() => {})
    }
  }, [])

  useEffect(() => {
    let active = true
    trackerRef.current.reset()
    attemptCountRef.current = 0
    blurrySkipCountRef.current = 0
    setPartialCandidate(null)
    setCameraReady(false)
    setCameraError('')
    setScanPhase('starting')

    const startCameraAndScanner = async () => {
      if (!window.isSecureContext) {
        setCameraError('Open Grosari POS using its trusted HTTPS address to scan a receipt.')
        setScanPhase('error')
        return
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('Camera access is unavailable in this browser. Open the app in Chrome over HTTPS or enter details manually.')
        setScanPhase('error')
        return
      }

      try {
        let stream
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
          })
        } catch (firstErr) {
          if (firstErr?.name === 'OverconstrainedError') {
            stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true })
          } else {
            throw firstErr
          }
        }

        if (!active) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }

        const video = videoRef.current
        streamRef.current = stream
        if (video) {
          video.muted = true
          video.playsInline = true
          video.autoplay = true
          video.srcObject = stream
          await video.play()
        }
        if (!active) return

        setCameraReady(true)
        setScanPhase('scanning')

        const session = await createReceiptOcrSession()
        if (!active) {
          await session.dispose().catch(() => {})
          return
        }
        ocrSessionRef.current = session
      } catch (cause) {
        if (active) {
          const base = cameraErrors[cause?.name] || 'Could not start the camera. Check camera permissions and try again.'
          setCameraError(`${base}${cause?.message ? ` (${cause.message})` : ''}`)
          setScanPhase('error')
        }
        releaseResources()
      }
    }

    void startCameraAndScanner()

    return () => {
      active = false
      releaseResources()
    }
  }, [releaseResources, sessionNonce])

  useEffect(() => {
    if (!cameraReady || cameraError) return undefined

    let cancelled = false

    const runScanTick = async () => {
      if (cancelled) return

      const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
      const video = videoRef.current
      const session = ocrSessionRef.current

      if (!isHidden && video?.videoWidth && video?.videoHeight && session && !ocrInFlightRef.current) {
        ocrInFlightRef.current = true
        const cropCanvas = document.createElement('canvas')
        try {
          // Crop cleanly inside the frame (4% edge margin) so full amounts and initial dots stay unclipped.
          const insetX = Math.floor(video.videoWidth * 0.04)
          const insetY = Math.floor(video.videoHeight * 0.04)
          const cropW = Math.max(1, video.videoWidth - insetX * 2)
          const cropH = Math.max(1, video.videoHeight - insetY * 2)
          cropCanvas.width = cropW
          cropCanvas.height = cropH
          const ctx = cropCanvas.getContext('2d', { willReadFrequently: true })
          ctx?.drawImage(video, insetX, insetY, cropW, cropH, 0, 0, cropW, cropH)

          const sharpness = computeCanvasSharpness(cropCanvas)
          const skipForBlur = sharpness > 0 && sharpness < MIN_SHARPNESS_SCORE && blurrySkipCountRef.current < 3
          if (skipForBlur) {
            blurrySkipCountRef.current += 1
          } else {
            blurrySkipCountRef.current = 0
            const scanResult = await session.scanCanvas(cropCanvas)
            if (cancelled) return

            attemptCountRef.current += 1
            const tracked = trackerRef.current.push(scanResult)

            if (tracked.detected) {
              setScanPhase('detected')
              if (tracked.best) setPartialCandidate(tracked.best)
            }

            if (tracked.stabilized && tracked.best) {
              const enhanced = enhanceOcrResult(tracked.best, { expectedTotalCentavos })
              releaseResources()
              onDetected?.(enhanced)
              return
            }
          }
        } catch {
          /* continue automatic scanning on next frame */
        } finally {
          cropCanvas.width = 0
          cropCanvas.height = 0
          ocrInFlightRef.current = false
        }
      }

      if (!cancelled) {
        timerRef.current = setTimeout(runScanTick, SCAN_INTERVAL_MS)
      }
    }

    timerRef.current = setTimeout(runScanTick, 350)

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !timerRef.current && !cancelled) {
        timerRef.current = setTimeout(runScanTick, 250)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisibility)
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [cameraReady, cameraError, expectedTotalCentavos, onDetected, releaseResources])

  const handleScreenshotUpload = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setCameraError('')
    setUploadingScreenshot(true)
    try {
      const scanned = await scanReceiptScreenshotFile(file, { expectedTotalCentavos })
      releaseResources()
      onDetected?.(scanned)
    } catch (err) {
      setCameraError(err.message || 'Could not read receipt screenshot.')
    } finally {
      setUploadingScreenshot(false)
    }
  }

  const handleRetry = () => {
    releaseResources()
    setSessionNonce((n) => n + 1)
  }

  const handleUsePartial = () => {
    if (!partialCandidate) return
    const enhanced = enhanceOcrResult(partialCandidate, { expectedTotalCentavos })
    releaseResources()
    onDetected?.(enhanced)
  }

  const handleManualFallback = () => {
    releaseResources()
    if (onManualEntry) onManualEntry()
    else onClose?.()
  }

  const statusHeadline = cameraError
    ? cameraError
    : scanPhase === 'detected'
      ? (partialCandidate?.evaluation?.amountAmbiguous
          ? 'Amount uncertain — hold steady or review manually...'
          : 'Receipt detected — reading details...')
      : cameraReady
        ? 'Scanning GCash receipt...'
        : 'Starting rear camera…'

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="gcash-scanner-title"
      className="fixed inset-0 z-50 flex flex-col bg-slate-950 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-white"
    >
      <div className="flex items-center justify-between px-4 py-3 sm:px-6">
        <div className="min-w-0 pr-3">
          <h2 id="gcash-scanner-title" className="text-base font-black sm:text-lg">
            Scan GCash receipt
          </h2>
          <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-300">
            {cameraReady && !cameraError && (
              <LoaderCircle size={13} className="shrink-0 animate-spin text-emerald-400" />
            )}
            <span>{statusHeadline}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            releaseResources()
            onClose?.()
          }}
          className="shrink-0 rounded-full bg-white/15 p-2.5 text-white hover:bg-white/25"
          aria-label="Close receipt scanner"
        >
          <X size={20} />
        </button>
      </div>

      <div className="relative mx-4 flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-3xl border border-white/20 bg-black">
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className="h-full max-h-[64dvh] w-full object-contain"
        />
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-[4%] rounded-2xl border-2 transition-colors ${
            scanPhase === 'detected'
              ? 'border-emerald-300 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)]'
              : 'border-emerald-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.35)]'
          }`}
        />
        {scanPhase === 'detected' && (
          <div className={`pointer-events-none absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full px-4 py-1.5 text-xs font-bold text-white shadow-lg ${
            partialCandidate?.evaluation?.amountAmbiguous ? 'bg-amber-600/95' : 'bg-emerald-600/95'
          }`}>
            <span className="inline-flex items-center gap-1.5">
              <ScanLine size={14} /> {partialCandidate?.evaluation?.amountAmbiguous ? 'Verify amount manually or hold steady...' : 'Receipt detected — reading details...'}
            </span>
          </div>
        )}
      </div>

      <div className="px-4 py-4 sm:px-6">
        <p role={cameraError ? 'alert' : 'status'} className={`text-center text-sm font-medium ${cameraError ? 'text-amber-300' : 'text-slate-200'}`}>
          {cameraError || 'Position the receipt inside the frame. Scanning happens automatically.'}
        </p>

        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={handleRetry}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-4 py-2.5 text-xs font-bold text-white hover:bg-white/20"
          >
            <RefreshCw size={14} /> Retry scan
          </button>

          {partialCandidate && (
            <button
              type="button"
              onClick={handleUsePartial}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sari-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-sari-700"
            >
              Review scanned details
            </button>
          )}

          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-emerald-300/40 bg-emerald-600/20 px-4 py-2.5 text-xs font-bold text-emerald-100 hover:bg-emerald-600/35">
            {uploadingScreenshot ? <LoaderCircle size={14} className="animate-spin" /> : <ImageUp size={14} />}
            <span>{uploadingScreenshot ? 'Reading screenshot…' : 'Upload Receipt Screenshot'}</span>
            <input
              type="file"
              accept="image/*"
              disabled={uploadingScreenshot}
              onChange={handleScreenshotUpload}
              className="hidden"
            />
          </label>

          <button
            type="button"
            onClick={handleManualFallback}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 bg-slate-900 px-4 py-2.5 text-xs font-bold text-slate-200 hover:bg-slate-800"
          >
            <Keyboard size={14} /> Enter details manually
          </button>
        </div>

        <p className="mt-2.5 text-center text-[11px] text-slate-400">
          Receipt text is read locally in your browser. Images are never saved or uploaded.
        </p>
      </div>
    </div>
  )
}
