import { useEffect, useRef, useState } from 'react'
import { BrowserMultiFormatReader } from '@zxing/browser'
import { BarcodeFormat, DecodeHintType } from '@zxing/library'
import { Camera, Keyboard, X } from 'lucide-react'
import { buildPublicAppUrl } from '../../utils/publicAppUrl'

const barcodeHints = new Map([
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

const cameraErrors = {
  AbortError: 'The browser interrupted camera startup. Close the scanner and try again.',
  NotAllowedError: 'Camera permission is blocked or the HTTPS certificate is not trusted. Allow camera access for this site in Chrome settings, then retry.',
  NotFoundError: 'No camera was found on this device.',
  NotReadableError: 'The camera is already in use by another app. Close it and try again.',
  OverconstrainedError: 'The rear camera could not meet the requested settings. Check that the camera is available and retry.',
  SecurityError: 'Camera access requires a secure HTTPS connection with a trusted certificate.',
}

function waitForVideoReady(video) {
  return new Promise((resolve, reject) => {
    let timeout
    const cleanup = () => {
      clearTimeout(timeout)
      video.removeEventListener('loadedmetadata', checkReady)
      video.removeEventListener('canplay', checkReady)
      video.removeEventListener('error', handleError)
    }
    const checkReady = () => {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
        cleanup()
        resolve()
      }
    }
    const handleError = () => {
      cleanup()
      reject(new Error('The camera started, but the video preview could not be loaded.'))
    }

    video.addEventListener('loadedmetadata', checkReady)
    video.addEventListener('canplay', checkReady)
    video.addEventListener('error', handleError)
    timeout = setTimeout(() => {
      cleanup()
      reject(new Error('The camera started, but no video frames arrived. Check camera permission and try again.'))
    }, 10000)
    checkReady()
  })
}

export default function BarcodeScanner({ onScan, onClose }) {
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const controlsRef = useRef(null)
  const noReadTimerRef = useRef(null)
  const onScanRef = useRef(onScan)
  const scannedRef = useRef(false)
  const [error, setError] = useState('')
  const [manual, setManual] = useState('')
  const [cameraStatus, setCameraStatus] = useState('Checking camera access…')
  const [diagnostics, setDiagnostics] = useState({
    secureContext: Boolean(window.isSecureContext),
    mediaDevices: Boolean(navigator.mediaDevices?.getUserMedia),
    permission: 'checking',
  })

  useEffect(() => {
    onScanRef.current = onScan
  }, [onScan])

  useEffect(() => {
    let active = true
    const video = videoRef.current

    const stopCamera = () => {
      controlsRef.current?.stop()
      controlsRef.current = null
      clearTimeout(noReadTimerRef.current)
      noReadTimerRef.current = null
      streamRef.current?.getTracks().forEach((track) => track.stop())
      streamRef.current = null
      if (video) {
        video.pause()
        video.srcObject = null
      }
    }

    const reportError = (cause) => {
      if (!active) return
      const message = cameraErrors[cause?.name]
      const details = cause?.message ? ` (${cause.message})` : ''
      setCameraStatus('Camera unavailable')
      setError(`${message || 'Could not start the camera. Check browser camera permissions and try again.'}${details}`)
    }

    const handleResult = (text) => {
      if (!active || scannedRef.current) return
      scannedRef.current = true
      clearTimeout(noReadTimerRef.current)
      stopCamera()
      onScanRef.current(text)
    }

    const startCamera = async () => {
      if (!window.isSecureContext) {
        setCameraStatus('Secure HTTPS required')
        setError('This page is not a secure context. Open the app using its HTTPS address and make sure Chrome shows no certificate warning.')
        return
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraStatus('Camera API unavailable')
        setError('Camera access is not available in this browser context. Open the app in current Android Chrome over HTTPS.')
        return
      }

      try {
        const permission = await navigator.permissions?.query({ name: 'camera' })
        if (active) {
          setDiagnostics((current) => ({ ...current, permission: permission?.state || 'unsupported' }))
        }
      } catch {
        if (active) setDiagnostics((current) => ({ ...current, permission: 'unavailable' }))
      }

      if (!active) return
      setCameraStatus('Requesting rear camera…')

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            focusMode: { ideal: 'continuous' },
          },
        })

        if (!active) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }

        streamRef.current = stream
        const videoTrack = stream.getVideoTracks()[0]
        if (!videoTrack) throw new Error('The camera did not provide a video track.')

        setDiagnostics((current) => ({ ...current, permission: 'granted' }))
        video.muted = true
        video.playsInline = true
        video.autoplay = true
        video.srcObject = stream
        await video.play()
        await waitForVideoReady(video)

        if (!active) return
        const reader = new BrowserMultiFormatReader(barcodeHints, {
          delayBetweenScanAttempts: 150,
          delayBetweenScanSuccess: 250,
        })
        const controls = await reader.decodeFromVideoElement(video, (result) => {
          if (result) {
            handleResult(result.getText())
          }
        })

        if (!active) {
          controls.stop()
          return
        }

        controlsRef.current = controls
        const facingMode = videoTrack.getSettings().facingMode
        setCameraStatus(`Camera ready${facingMode ? ` (${facingMode})` : ''} — point it at a barcode`)
        noReadTimerRef.current = setTimeout(() => {
          if (active && !scannedRef.current) {
            setCameraStatus('Still scanning — move closer, steady the phone, and keep the full barcode in view')
          }
        }, 8000)
      } catch (cause) {
        stopCamera()
        reportError(cause)
      }
    }

    startCamera()

    return () => {
      active = false
      stopCamera()
    }
  }, [])

  const submit = (event) => {
    event.preventDefault()
    const value = manual.trim()
    if (!value || scannedRef.current) return
    scannedRef.current = true
    onScanRef.current(value)
  }

  return <div className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-slate-950 text-white">
    <div className="flex items-center justify-between p-4">
      <div>
        <h2 className="font-bold">Scan barcode</h2>
        <p className="text-xs text-slate-400">Point the rear camera at a retail barcode</p>
        <p className="mt-1 text-[11px] text-slate-400">
          Secure context: {diagnostics.secureContext ? 'yes' : 'no'} · Camera API: {diagnostics.mediaDevices ? 'available' : 'unavailable'} · Permission: {diagnostics.permission}
        </p>
      </div>
      <button onClick={onClose} className="rounded-full bg-white/10 p-2" aria-label="Close barcode scanner"><X /></button>
    </div>
    <div className="relative mx-4 overflow-hidden rounded-3xl border border-white/20 bg-black">
      <video ref={videoRef} autoPlay muted playsInline className="aspect-[4/3] w-full object-cover"/>
      <div className="pointer-events-none absolute inset-[18%] rounded-2xl border-2 border-emerald-400"/>
      <Camera className="absolute bottom-4 left-1/2 -translate-x-1/2 text-white/70"/>
    </div>
    <p role="status" className={`mx-4 mt-2 text-center text-xs ${error ? 'text-amber-300' : 'text-slate-300'}`}>{error || cameraStatus}</p>
    <div className="mt-auto rounded-t-3xl bg-white p-5 text-slate-900">
      <div className="mb-3 flex items-center gap-2"><Keyboard size={18}/><h3 className="font-bold">Manual / keyboard scanner</h3></div>
      {error && <p className="mb-3 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">{error}</p>}
      <form onSubmit={submit} className="flex gap-2">
        <input autoFocus={!!error} value={manual} onChange={(event) => setManual(event.target.value)} placeholder="Enter barcode or SKU" className="min-w-0 flex-1 rounded-xl border border-slate-300 px-4 py-3 outline-none focus:border-sari-600"/>
        <button className="rounded-xl bg-sari-700 px-5 font-bold text-white">Find</button>
      </form>
      <p className="mt-3 text-xs text-slate-500">USB and Bluetooth scanners work when this field is focused, or open <span className="font-mono font-semibold text-sari-700">{buildPublicAppUrl('/scan')}</span> on your phone.</p>
    </div>
  </div>
}
