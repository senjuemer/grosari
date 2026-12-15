import { useEffect, useRef, useState } from 'react'
import { Check, LoaderCircle, RotateCw, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react'

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp'])
const DEFAULT_FRAME_PX = 272

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    if (!blob || typeof FileReader === 'undefined') {
      resolve(null)
      return
    }
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
    reader.onerror = () => reject(new Error('Could not read the selected image file.'))
    reader.readAsDataURL(blob)
  })
}

function dataUrlToFile(dataUrl, fileName, mimeType) {
  const [, base64] = String(dataUrl || '').split(',')
  if (!base64) return null
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  const blob = new Blob([bytes], { type: mimeType })
  const file = new File([blob], fileName, { type: mimeType })
  return { blob, file }
}

/**
 * Reusable mobile- and desktop-friendly 1:1 image crop, pan, zoom, and 90°
 * rotation modal for Profile Picture, GCash QR Code, and Product Images.
 */
export default function ImageCropModal({
  open,
  file = null,
  src = '',
  mode = 'product', // 'avatar' | 'qr' | 'product' | 'square'
  aspectLabel = '1:1',
  title = 'Crop & adjust image',
  outputSize = mode === 'avatar' ? 512 : 640,
  maxOutputBytes = 145 * 1024,
  outputType = mode === 'qr' ? 'image/png' : 'image/jpeg',
  onCancel,
  onConfirm,
}) {
  const minZoom = mode === 'qr' || mode === 'product' ? 0.8 : 1
  const [imageUrl, setImageUrl] = useState('')
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 })
  const [zoom, setZoom] = useState(1)
  const [rotation, setRotation] = useState(0)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const imgRef = useRef(null)
  const dragRef = useRef({ active: false, startX: 0, startY: 0, baseX: 0, baseY: 0 })

  useEffect(() => {
    if (!open) {
      setImageUrl('')
      setNaturalSize({ width: 0, height: 0 })
      setZoom(1)
      setRotation(0)
      setOffset({ x: 0, y: 0 })
      setError('')
      setBusy(false)
      return undefined
    }

    let cancelled = false
    let objectUrl = ''
    setZoom(1)
    setRotation(0)
    setOffset({ x: 0, y: 0 })
    setError('')

    if (file) {
      const mime = String(file.type || '').toLowerCase()
      if (mime && !ALLOWED_IMAGE_MIMES.has(mime) && !mime.startsWith('image/')) {
        setError('Only PNG, JPEG, or WebP images are supported.')
        return undefined
      }
      if (typeof URL?.createObjectURL === 'function') {
        objectUrl = URL.createObjectURL(file)
        setImageUrl(objectUrl)
      } else {
        void blobToDataUrl(file).then((url) => {
          if (!cancelled && url) setImageUrl(url)
        }).catch(() => {
          if (!cancelled) setError('Could not load the selected image.')
        })
      }
    } else if (src) {
      setImageUrl(src)
    }

    return () => {
      cancelled = true
      if (objectUrl && typeof URL?.revokeObjectURL === 'function') {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }, [open, file, src])

  if (!open) return null

  const rotated90 = rotation === 90 || rotation === 270
  const natW = naturalSize.width || 1
  const natH = naturalSize.height || 1
  const rotatedW = rotated90 ? natH : natW
  const rotatedH = rotated90 ? natW : natH
  // Base scale: 'qr'/'product' default to contain/fit cleanly inside the square so QR corners are preserved;
  // 'avatar' defaults to cover so circular avatars fill edge-to-edge cleanly.
  const baseScale = mode === 'qr' || mode === 'product'
    ? Math.min(DEFAULT_FRAME_PX / rotatedW, DEFAULT_FRAME_PX / rotatedH)
    : Math.max(DEFAULT_FRAME_PX / rotatedW, DEFAULT_FRAME_PX / rotatedH)

  const displayScale = baseScale * zoom
  const displayW = natW * displayScale
  const displayH = natH * displayScale

  function clampOffset(nextX, nextY) {
    const limit = DEFAULT_FRAME_PX * Math.max(0.65, zoom)
    return {
      x: Math.max(-limit, Math.min(limit, nextX)),
      y: Math.max(-limit, Math.min(limit, nextY)),
    }
  }

  function handlePointerDown(event) {
    if (!imageUrl || busy) return
    event.preventDefault()
    event.currentTarget?.setPointerCapture?.(event.pointerId)
    dragRef.current = {
      active: true,
      startX: event.clientX,
      startY: event.clientY,
      baseX: offset.x,
      baseY: offset.y,
    }
  }

  function handlePointerMove(event) {
    if (!dragRef.current.active) return
    const dx = event.clientX - dragRef.current.startX
    const dy = event.clientY - dragRef.current.startY
    setOffset(clampOffset(dragRef.current.baseX + dx, dragRef.current.baseY + dy))
  }

  function handlePointerUp(event) {
    if (!dragRef.current.active) return
    dragRef.current.active = false
    event.currentTarget?.releasePointerCapture?.(event.pointerId)
  }

  function handleRotate() {
    setRotation((prev) => (prev + 90) % 360)
  }

  function handleReset() {
    setZoom(1)
    setRotation(0)
    setOffset({ x: 0, y: 0 })
  }

  async function renderCroppedOutput() {
    const imgEl = imgRef.current
    const fallbackFileName = file?.name || `${mode}-cropped.jpg`

    if (!imgEl || typeof document === 'undefined') {
      const dataUrl = imageUrl?.startsWith('data:') ? imageUrl : await blobToDataUrl(file)
      return { file: file || null, dataUrl: dataUrl || src || '' }
    }

    const canvas = document.createElement('canvas')
    canvas.width = outputSize
    canvas.height = outputSize
    const ctx = typeof canvas?.getContext === 'function' ? canvas.getContext('2d') : null
    if (!ctx) {
      const dataUrl = imageUrl?.startsWith('data:') ? imageUrl : await blobToDataUrl(file)
      return { file: file || null, dataUrl: dataUrl || src || '' }
    }

    const targetRatio = outputSize / DEFAULT_FRAME_PX
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, outputSize, outputSize)
    ctx.save()
    ctx.translate(outputSize / 2 + offset.x * targetRatio, outputSize / 2 + offset.y * targetRatio)
    ctx.rotate((rotation * Math.PI) / 180)
    const drawW = displayW * targetRatio
    const drawH = displayH * targetRatio
    ctx.drawImage(imgEl, -drawW / 2, -drawH / 2, drawW, drawH)
    ctx.restore()

    let chosenMime = outputType
    let dataUrl = canvas.toDataURL(chosenMime, 0.88)
    if (chosenMime === 'image/png' && dataUrl.length * 0.75 > maxOutputBytes) {
      chosenMime = 'image/jpeg'
      dataUrl = canvas.toDataURL('image/jpeg', 0.86)
    }

    let q = 0.84
    while (chosenMime === 'image/jpeg' && dataUrl.length * 0.75 > maxOutputBytes && q > 0.42) {
      q -= 0.08
      dataUrl = canvas.toDataURL('image/jpeg', q)
    }

    const ext = chosenMime === 'image/png' ? 'png' : 'jpg'
    const baseName = String(fallbackFileName).replace(/\.[^.]+$/, '') || `${mode}-cropped`
    const converted = dataUrlToFile(dataUrl, `${baseName}.${ext}`, chosenMime)
    return {
      dataUrl,
      file: converted?.file || file,
      blob: converted?.blob || null,
    }
  }

  async function handleConfirm() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await renderCroppedOutput()
      await onConfirm?.(result)
    } catch (err) {
      setError(err?.message || 'Could not process the cropped image.')
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="image-crop-modal-title"
    >
      <div className="flex max-h-[94dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-sari-700">Image Editor</p>
              {aspectLabel && (
                <span className="rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-950">
                  {aspectLabel}
                </span>
              )}
            </div>
            <h2 id="image-crop-modal-title" className="mt-0.5 text-lg font-black text-slate-900">{title}</h2>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Cancel image crop"
            className="rounded-xl bg-slate-100 p-2 text-slate-500 hover:bg-slate-200 disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-5">
          {error && (
            <p role="alert" className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
              {error}
            </p>
          )}

          <div className="flex flex-col items-center">
            <div
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              style={{ width: `${DEFAULT_FRAME_PX}px`, height: `${DEFAULT_FRAME_PX}px`, touchAction: 'none' }}
              aria-label="Crop frame"
              className={`relative select-none overflow-hidden rounded-2xl border-2 border-slate-300 shadow-inner cursor-grab active:cursor-grabbing ${
                mode === 'qr' ? 'bg-white' : 'bg-slate-900'
              }`}
            >
              {imageUrl && (
                <img
                  ref={imgRef}
                  src={imageUrl}
                  alt="Crop preview"
                  draggable={false}
                  onLoad={(e) => {
                    const el = e.currentTarget
                    setNaturalSize({
                      width: el.naturalWidth || 400,
                      height: el.naturalHeight || 400,
                    })
                  }}
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    width: `${displayW}px`,
                    height: `${displayH}px`,
                    maxWidth: 'none',
                    maxHeight: 'none',
                    transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px)) rotate(${rotation}deg)`,
                    transformOrigin: 'center center',
                    pointerEvents: 'none',
                  }}
                />
              )}

              {/* Crop Guide Overlay */}
              {mode === 'avatar' ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-full border-2 border-dashed border-white/90 shadow-[0_0_0_9999px_rgba(15,23,42,0.45)]"
                />
              ) : (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-3 rounded-xl border-2 border-dashed border-sari-500/70"
                />
              )}
            </div>

            <p className="mt-2.5 text-center text-xs text-slate-500">
              {mode === 'qr'
                ? 'Drag to center and zoom out slightly so all 4 QR corners stay visible.'
                : 'Drag photo to reposition. Use zoom or rotate below.'}
            </p>
          </div>

          {/* Controls */}
          <div className="mt-4 space-y-3 rounded-2xl border border-slate-100 bg-slate-50 p-3.5">
            <label className="block">
              <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                <span className="inline-flex items-center gap-1.5">
                  <ZoomOut size={14} className="text-slate-400" /> Zoom
                </span>
                <span className="inline-flex items-center gap-1 text-sari-700">
                  {zoom.toFixed(2)}x <ZoomIn size={14} />
                </span>
              </div>
              <input
                type="range"
                aria-label="Zoom"
                min={minZoom}
                max={3}
                step={0.05}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="mt-2 h-2 w-full cursor-pointer accent-sari-700"
              />
            </label>

            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={handleRotate}
                className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                <RotateCw size={14} /> Rotate 90°
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleReset}
                className="inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                <RotateCcw size={14} /> Reset
              </button>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-slate-100 px-5 pt-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] sm:pb-4">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="min-h-11 rounded-xl border border-slate-200 px-4 text-sm font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !imageUrl}
            onClick={() => void handleConfirm()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-sari-700 px-5 text-sm font-bold text-white hover:bg-sari-800 disabled:opacity-60"
          >
            {busy ? <LoaderCircle size={16} className="animate-spin" /> : <Check size={16} />}
            <span>{busy ? 'Applying…' : 'Apply & Save'}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
