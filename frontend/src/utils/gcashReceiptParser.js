import {
  evaluateReceiptScan,
  parseGcashReceipt,
  parseStrictPesoToken,
  preprocessReceiptCanvas,
  refineOcrLinesWithCanvasPixels,
} from './gcashReceipt'

const DEFAULT_STALE_MINUTES = 30

export function formatLocalDateTimeInput(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (v) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * Corrects common OCR digit confusions inside numeric GCash reference codes.
 */
export function normalizeScannedGcashReference(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^(?:ref(?:erence)?\.?\s*(?:no\.?|number|#)?\s*[:-]?\s*)/i, '')
    .replace(/[\s\-_.]/g, '')
    .toUpperCase()
    .replace(/[OQ]/g, '0')
    .replace(/[IL|]/g, '1')
    .replace(/S/g, '5')
    .replace(/B/g, '8')
  return cleaned.replace(/\D/g, '') || String(raw || '').replace(/[\s-]/g, '').toUpperCase()
}

export function isValidGcashReference13(ref) {
  return /^\d{13}$/.test(normalizeScannedGcashReference(ref))
}

function parseNumericDateFallback(rawText) {
  const text = String(rawText || '')
  // Matches MM/DD/YYYY HH:MM[:SS] [AM|PM] or YYYY-MM-DD HH:MM
  const mdy = text.match(
    /\b(0?[1-9]|1[0-2])[/-](0?[1-9]|[12]\d|3[01])[/-](20\d{2})\s*,?\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?\b/i,
  )
  if (mdy) {
    const month = Number(mdy[1]) - 1
    const day = Number(mdy[2])
    const year = Number(mdy[3])
    let hour = Number(mdy[4])
    const minute = Number(mdy[5])
    const meridiem = mdy[6]?.toUpperCase()
    if (meridiem === 'PM' && hour < 12) hour += 12
    if (meridiem === 'AM' && hour === 12) hour = 0
    const d = new Date(year, month, day, hour, minute, 0, 0)
    if (!Number.isNaN(d.getTime())) {
      return formatLocalDateTimeInput(d)
    }
  }

  const ymd = text.match(/\b(20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])[T\s](\d{1,2}):(\d{2})/)
  if (ymd) {
    const d = new Date(
      Number(ymd[1]),
      Number(ymd[2]) - 1,
      Number(ymd[3]),
      Number(ymd[4]),
      Number(ymd[5]),
      0,
      0,
    )
    if (!Number.isNaN(d.getTime())) {
      return formatLocalDateTimeInput(d)
    }
  }
  return ''
}

function parseSenderNameFallback(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  for (const line of lines) {
    const explicit = line.match(
      /^(?:sender|from|paid\s*by|sent\s*by)\s*[:-]\s*([A-Za-z][A-Za-z*.\s'-]{2,60})$/i,
    )
    if (explicit?.[1]) return explicit[1].trim()
  }

  for (const line of lines) {
    // Masked GCash Express Send style: MA*** A. or JU** D.
    if (/^[A-Za-z]{1,4}\*{2,}[A-Za-z*.\s'-]*$/.test(line)) {
      return line
    }
  }
  return ''
}

/**
 * Enhanced HTML5 Canvas preprocessing for GCash screenshots and phone-camera shots:
 *  - Upscales small receipts to ~1200px width
 *  - Converts to grayscale
 *  - Detects dark-mode receipts (avg luminance < 115) and inverts them
 *  - Applies adaptive contrast stretching + optional 3x3 sharpening kernel
 */
export function preprocessGcashReceiptCanvas(sourceCanvas, { targetWidth = 1200, sharpen = true } = {}) {
  const base = preprocessReceiptCanvas(sourceCanvas)
  if (!base?.canvas || !base?.imageData) return null

  const { canvas } = base
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return base

  // Re-scale to requested width if significantly different
  if (targetWidth && canvas.width !== targetWidth && sourceCanvas.width > 0) {
    const scale = targetWidth / sourceCanvas.width
    const w = Math.max(1, Math.round(targetWidth))
    const h = Math.max(1, Math.round(sourceCanvas.height * scale))
    canvas.width = w
    canvas.height = h
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(sourceCanvas, 0, 0, w, h)
  }

  const w = canvas.width
  const h = canvas.height
  const img = ctx.getImageData(0, 0, w, h)
  const px = img.data

  // Compute grayscale + average luminance for dark-mode detection
  let lumSum = 0
  const pixelCount = w * h
  const gray = new Uint8ClampedArray(pixelCount)
  for (let i = 0, p = 0; i < px.length; i += 4, p += 1) {
    const l = Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2])
    gray[p] = l
    lumSum += l
  }
  const avgLum = pixelCount > 0 ? lumSum / pixelCount : 255
  const isDarkMode = avgLum < 115
  if (isDarkMode) {
    for (let p = 0; p < pixelCount; p += 1) {
      gray[p] = 255 - gray[p]
    }
  }

  // Adaptive contrast enhancement + optional 3x3 sharpen kernel
  const output = new Uint8ClampedArray(pixelCount)
  if (sharpen && w >= 3 && h >= 3) {
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const idx = y * w + x
        if (y === 0 || y === h - 1 || x === 0 || x === w - 1) {
          output[idx] = gray[idx]
          continue
        }
        const sharp =
          5 * gray[idx] -
          gray[idx - 1] -
          gray[idx + 1] -
          gray[idx - w] -
          gray[idx + w]
        output[idx] = Math.max(0, Math.min(255, sharp))
      }
    }
  } else {
    output.set(gray)
  }

  // Soft adaptive thresholding preserving anti-aliased edges
  for (let p = 0, i = 0; p < pixelCount; p += 1, i += 4) {
    let val = output[p]
    if (val < 90) val = Math.max(0, Math.round(val * 0.7))
    else if (val > 195) val = Math.min(255, Math.round(val + (255 - val) * 0.6))
    px[i] = val
    px[i + 1] = val
    px[i + 2] = val
    px[i + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  return { canvas, imageData: img, isDarkMode }
}

/**
 * Parses OCR text from GCash receipts (Express Send, Send Money, QR Pay) into structured fields
 * with 13-digit reference validation, centavo amount mismatch detection, and timestamp staleness checks.
 */
export function parseGcashReceiptText(
  rawText,
  { expectedTotalCentavos = null, now = new Date(), staleThresholdMinutes = DEFAULT_STALE_MINUTES } = {},
) {
  const base = parseGcashReceipt(rawText, { includeMeta: true })

  // Reference parsing & normalization
  const textStr = String(rawText || '')
  let rawRef = base.reference || ''
  if (!rawRef) {
    const labeled = textStr.match(
      /(?:ref(?:erence)?\.?\s*(?:no\.?|number|#)?)\s*[:-]?\s*([A-Za-z0-9\s-]{8,24})/i,
    )
    if (labeled?.[1]) rawRef = labeled[1].trim()
  }
  const normalizedReference = rawRef ? normalizeScannedGcashReference(rawRef) : ''
  const isValid13Digit = /^\d{13}$/.test(normalizedReference)
  const referenceConfidence = isValid13Digit
    ? 'high'
    : normalizedReference.length >= 9
      ? 'medium'
      : 'low'

  // Sender name across templates
  const rawSender = (base.name || parseSenderNameFallback(textStr) || '').trim()
  const senderName = rawSender.replace(/^(?:sender|from|paid\s*by|sent\s*by)\s*[:-]\s*/i, '').trim()

  // Amount into centavos
  let amountCentavos = null
  const amountDisplay = base.amount || ''
  if (amountDisplay) {
    const strict = parseStrictPesoToken(amountDisplay)
    if (strict.ok) {
      amountCentavos = strict.centavos
    } else {
      const num = Number(String(amountDisplay).replace(/,/g, ''))
      if (Number.isFinite(num) && num > 0) amountCentavos = Math.round(num * 100)
    }
  } else {
    const fallbackAmt = textStr.match(/(?:₱|PHP|Total\s*Amount\s*Sent|Amount)\s*[:-]?\s*([\d,]+\.\d{2})/i)
    if (fallbackAmt?.[1]) {
      const strict = parseStrictPesoToken(fallbackAmt[1])
      if (strict.ok) amountCentavos = strict.centavos
    }
  }

  const hasExpected = Number.isSafeInteger(expectedTotalCentavos) && expectedTotalCentavos > 0
  const amountDiffCentavos =
    hasExpected && amountCentavos !== null ? amountCentavos - expectedTotalCentavos : 0
  const amountMismatch = hasExpected && amountCentavos !== null && amountCentavos !== expectedTotalCentavos

  // Date & time + staleness/date-mismatch warnings
  const transactionAt = base.transactionAt || parseNumericDateFallback(textStr)
  let ageMinutes = null
  let isStale = false
  let isDifferentDate = false

  if (transactionAt) {
    const parsedTime = Date.parse(transactionAt)
    const nowTime = now instanceof Date ? now.getTime() : Date.parse(now)
    if (Number.isFinite(parsedTime) && Number.isFinite(nowTime)) {
      ageMinutes = Math.round((nowTime - parsedTime) / 60_000)
      if (ageMinutes > staleThresholdMinutes) {
        isStale = true
      }
      const receiptDate = new Date(parsedTime)
      const currentDate = new Date(nowTime)
      if (
        receiptDate.getFullYear() !== currentDate.getFullYear() ||
        receiptDate.getMonth() !== currentDate.getMonth() ||
        receiptDate.getDate() !== currentDate.getDate()
      ) {
        isDifferentDate = true
      }
    }
  }

  const warnings = []
  if (normalizedReference && !isValid13Digit) {
    warnings.push('Reference number does not match standard 13-digit GCash format. Verify before confirming.')
  }
  if (amountMismatch) {
    warnings.push(
      `Scanned amount (₱${(amountCentavos / 100).toFixed(2)}) does not match sale total due (₱${(expectedTotalCentavos / 100).toFixed(2)}).`,
    )
  }
  if (isDifferentDate) {
    warnings.push('Receipt date does not match today’s date.')
  } else if (isStale) {
    warnings.push(`Receipt timestamp is ${ageMinutes} minutes old (over ${staleThresholdMinutes} minutes).`)
  }

  return {
    ...base,
    name: senderName,
    senderName,
    reference: isValid13Digit ? normalizedReference : base.reference || rawRef,
    normalizedReference,
    isValid13Digit,
    referenceConfidence,
    amount: amountCentavos !== null ? (amountCentavos / 100).toFixed(2) : amountDisplay,
    amountCentavos,
    amountMismatch,
    amountDiffCentavos,
    transactionAt,
    ageMinutes,
    isStale,
    isDifferentDate,
    warnings,
  }
}

export function enhanceOcrResult(result, options = {}) {
  if (!result) return null
  const text = String(result.text || '')
  const parsed = text
    ? parseGcashReceiptText(text, options)
    : parseGcashReceiptText(
      [
        result.name ? `Sender: ${result.name}` : '',
        result.amount ? `₱ ${result.amount}` : '',
        result.reference ? `Ref. No. ${result.reference}` : '',
        result.transactionAt || '',
      ].join('\n'),
      options,
    )
  return {
    ...result,
    ...parsed,
    name: result.name || parsed.name,
    senderName: parsed.senderName || result.name || '',
    reference: result.reference || parsed.reference,
    normalizedReference: parsed.normalizedReference || normalizeScannedGcashReference(result.reference),
    amount: result.amount || parsed.amount,
    transactionAt: parsed.transactionAt || result.transactionAt,
  }
}

/**
 * Runs the enhanced Canvas preprocessing + Tesseract.js OCR + parser pipeline
 * on an uploaded receipt screenshot file.
 */
export async function scanReceiptScreenshotFile(file, { expectedTotalCentavos = null, onProgress = () => { } } = {}) {
  if (!file?.type?.startsWith?.('image/')) {
    throw new Error('Select a valid PNG, JPEG, or WebP receipt screenshot.')
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('Receipt screenshot must be 15 MB or smaller.')
  }

  const { createWorker } = await import('tesseract.js')
  const worker = await createWorker('eng', 1, {
    logger: ({ status, progress }) => onProgress({ status, progress }),
  })

  try {
    let recognized = null
    if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
      const bitmap = await createImageBitmap(file).catch(() => null)
      if (bitmap) {
        const srcCanvas = document.createElement('canvas')
        srcCanvas.width = bitmap.width
        srcCanvas.height = bitmap.height
        srcCanvas.getContext('2d', { willReadFrequently: true })?.drawImage(bitmap, 0, 0)
        bitmap.close?.()
        const pre = preprocessGcashReceiptCanvas(srcCanvas)
        const target = pre?.canvas || srcCanvas
        recognized = await worker.recognize(target, {}, { text: true, blocks: true })
        if (pre?.canvas) {
          pre.canvas.width = 0
          pre.canvas.height = 0
        }
        srcCanvas.width = 0
        srcCanvas.height = 0
      }
    }

    if (!recognized) {
      recognized = await worker.recognize(file)
    }

    const rawText = String(recognized?.data?.text || '')
    if (!rawText.trim()) {
      throw new Error('No readable text found in screenshot. Enter the GCash details manually.')
    }

    let refinedText = rawText
    if (Array.isArray(recognized?.data?.blocks) && recognized?.data?.blocks.length) {
      const lines = recognized.data.blocks.flatMap((b) =>
        (b.paragraphs || []).flatMap((p) => p.lines || []),
      )
      const pixelRes = lines.length ? refineOcrLinesWithCanvasPixels(lines, null) : null
      if (pixelRes?.visuallyVerified && pixelRes.text) {
        refinedText = pixelRes.text
      }
    }

    const confidence = Number(recognized?.data?.confidence ?? 0)
    const parsed = parseGcashReceiptText(refinedText, { expectedTotalCentavos })
    const evaluation = evaluateReceiptScan(parsed, { ocrConfidence: confidence })
    return {
      ...parsed,
      confidence,
      text: rawText,
      evaluation,
    }
  } finally {
    await worker.terminate().catch(() => { })
  }
}
