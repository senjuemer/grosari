const monthNames = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
  sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10,
  dec: 11, december: 11,
}

const MONTH_NAME_REGEX_PART = 'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?'
const DATE_TIME_MONTH_FIRST = new RegExp(`\\b(${MONTH_NAME_REGEX_PART})\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})(?:[,\\s]+(\\d{1,2}):(\\d{2})\\s*(AM|PM))?\\b`, 'i')
const DATE_TIME_DAY_FIRST = new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_NAME_REGEX_PART})\\.?,?\\s+(\\d{4})(?:[,\\s]+(\\d{1,2}):(\\d{2})\\s*(AM|PM))?\\b`, 'i')
const TIME_ONLY_REGEX = /\b(\d{1,2}):(\d{2})\s*(AM|PM)\b/i
const MASKING_GLYPH_REGEX = /[•●·◦∙⚫]/g
const AMOUNT_UNVERIFIED_MESSAGE = 'Amount could not be verified. Please check the receipt.'

export { AMOUNT_UNVERIFIED_MESSAGE }

/**
 * Strictly validates a Philippine Peso currency string without naive parseFloat truncation.
 * Supports grouped (1,000.00 / 100,000.00) and plain (1000.00 / 100.00 / 1.00) 2-decimal values.
 * Rejects malformed separators such as "1,00.00" or "1.000.00".
 */
export function parseStrictPesoToken(rawToken) {
  const cleaned = String(rawToken || '')
    .trim()
    .replace(/^(?:₱|PHP|Php|P)\s*/i, '')
    .replace(/\s+/g, '')

  if (!cleaned) {
    return { ok: false, reason: 'EMPTY', raw: String(rawToken || '') }
  }

  const validGrouped = /^\d{1,3}(?:,\d{3})+\.\d{2}$/
  const validPlain = /^\d{1,9}\.\d{2}$/

  if (!validGrouped.test(cleaned) && !validPlain.test(cleaned)) {
    return { ok: false, reason: 'AMBIGUOUS_FORMAT', raw: cleaned }
  }

  const normalizedDigits = cleaned.replace(/,/g, '')
  const [wholePart, fracPart] = normalizedDigits.split('.')
  const whole = Number(wholePart)
  const frac = Number(fracPart)
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) {
    return { ok: false, reason: 'OVERFLOW', raw: cleaned }
  }
  const centavos = whole * 100 + frac
  if (!Number.isSafeInteger(centavos) || centavos <= 0 || centavos >= 100_000_000_00) {
    return { ok: false, reason: 'OUT_OF_RANGE', raw: cleaned }
  }

  return {
    ok: true,
    centavos,
    formatted: `${whole}.${fracPart}`,
  }
}

function formatIsoLocalParts(year, monthIndex, day, hour, minute) {
  const date = new Date(year, monthIndex, day, hour, minute)
  if (date.getFullYear() !== year || date.getMonth() !== monthIndex || date.getDate() !== day) {
    return null
  }
  const pad = (v) => String(v).padStart(2, '0')
  const displayHour = hour % 12 || 12
  const ampm = hour >= 12 ? 'PM' : 'AM'
  return {
    transactionDate: `${year}-${pad(monthIndex + 1)}-${pad(day)}`,
    transactionTime: `${displayHour}:${pad(minute)} ${ampm}`,
    transactionAt: `${year}-${pad(monthIndex + 1)}-${pad(day)}T${pad(hour)}:${pad(minute)}`,
  }
}

export function parseReceiptDateTime(text) {
  const source = String(text || '')
  let monthName = null
  let day = null
  let year = null
  let hourStr = null
  let minStr = null
  let period = null

  const mFirst = source.match(DATE_TIME_MONTH_FIRST)
  if (mFirst) {
    monthName = mFirst[1]
    day = Number(mFirst[2])
    year = Number(mFirst[3])
    hourStr = mFirst[4]
    minStr = mFirst[5]
    period = mFirst[6]
  } else {
    const dFirst = source.match(DATE_TIME_DAY_FIRST)
    if (dFirst) {
      day = Number(dFirst[1])
      monthName = dFirst[2]
      year = Number(dFirst[3])
      hourStr = dFirst[4]
      minStr = dFirst[5]
      period = dFirst[6]
    }
  }

  if (!monthName || !year || !day) {
    return { transactionDate: '', transactionTime: '', transactionAt: '' }
  }

  if (!hourStr || !minStr || !period) {
    const lines = source.split(/\r?\n/)
    const dateLineIdx = lines.findIndex((line) => DATE_TIME_MONTH_FIRST.test(line) || DATE_TIME_DAY_FIRST.test(line))
    const searchWindow = dateLineIdx >= 0
      ? lines.slice(Math.max(0, dateLineIdx - 1), Math.min(lines.length, dateLineIdx + 3)).join(' ')
      : source
    const timeMatch = searchWindow.match(TIME_ONLY_REGEX)
    if (!timeMatch) {
      return { transactionDate: '', transactionTime: '', transactionAt: '' }
    }
    hourStr = timeMatch[1]
    minStr = timeMatch[2]
    period = timeMatch[3]
  }

  const month = monthNames[monthName.toLowerCase()]
  const rawHour = Number(hourStr)
  const minute = Number(minStr)
  if (month === undefined || !Number.isInteger(rawHour) || rawHour < 1 || rawHour > 12 || !Number.isInteger(minute) || minute < 0 || minute > 59) {
    return { transactionDate: '', transactionTime: '', transactionAt: '' }
  }

  let hour = rawHour % 12
  if (period.toUpperCase() === 'PM') hour += 12

  const formatted = formatIsoLocalParts(year, month, day, hour, minute)
  return formatted || { transactionDate: '', transactionTime: '', transactionAt: '' }
}

/**
 * Normalizes confirmed GCash masking symbols (Unicode bullets or 2+ ASCII ellipsis dots)
 * into '*' 1:1 while preserving case, token spaces, and trailing initial periods (e.g. "D.", "M.").
 * Never blindly substitutes lowercase letters like 'e' or 'o' without visual dot evidence.
 */
export function normalizeMaskedCustomerName(rawName) {
  let value = String(rawName || '').trim().replace(/\s+/g, ' ')
  if (!value) return { name: '', nameUncertain: false }

  // 1. Convert Unicode circular masking glyphs (• ● · ◦ ∙ ⚫) 1:1 to '*'.
  value = value.replace(MASKING_GLYPH_REGEX, '*')

  // 2. Convert 2+ masking ASCII periods (including OCR-spaced ". . .") into matching '*' count
  // without altering single trailing initial periods such as "D." or "M.".
  value = value.replace(/((?:\.\s*){2,})/g, (match) => {
    const dotCount = (match.match(/\./g) || []).length
    return '*'.repeat(dotCount)
  })

  // 3. Tighten stray OCR whitespace directly adjacent to '*' inside a single masked word ("EL * * * A" -> "EL***A").
  value = value.replace(/([A-Za-z*])\s+(\*+)\s*([A-Za-z*])/g, '$1$2$3')
  value = value.replace(/(\*)\s+(\*)/g, '$1$2')
  value = value.replace(/\s+/g, ' ').trim()

  // Check whether any unexplained lowercase sequence remains inside a masked GCash name line.
  const withoutMasks = value.replace(/\*/g, '')
  const hasLowercaseLetters = /[a-z]/.test(withoutMasks)
  const hasMasks = value.includes('*')

  return {
    name: value,
    nameUncertain: hasLowercaseLetters || (!hasMasks && value.length > 0 && !/\b[A-Z]\.$/.test(value)),
  }
}

function parsePhone(text) {
  const match = String(text || '').match(/(?:\+?63|0)\s*[\d][\d\s().-]{7,14}/)
  if (!match) return ''
  const digits = match[0].replace(/\D/g, '')
  if (digits.startsWith('63') && digits.length >= 12) return `+${digits.slice(0, 12)}`
  if (digits.startsWith('0') && digits.length === 11) return digits
  return ''
}

function stripDatesAndTimes(line) {
  return String(line || '')
    .replace(new RegExp(DATE_TIME_MONTH_FIRST.source, 'gi'), ' ')
    .replace(new RegExp(DATE_TIME_DAY_FIRST.source, 'gi'), ' ')
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}\s*(?:AM|PM)\b/gi, ' ')
    .replace(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\b/gi, ' ')
    .trim()
}

function parseReference(text) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!/\bref(?:erence)?\s*(?:no\.?|number)?\b/i.test(line)) continue

    const afterLabel = line.replace(/^.*?\bref(?:erence)?\s*(?:no\.?|number)?\s*[:#.-]?\s*/i, '')
    const cleanedSameLine = stripDatesAndTimes(afterLabel)
    const candidateSource = cleanedSameLine || stripDatesAndTimes(lines[i + 1] || '')

    const groupedDigits = candidateSource.match(/\b(\d{3,5}(?:\s+\d{3,6}){1,4})\b/)
    if (groupedDigits) {
      const normalized = groupedDigits[1].trim().replace(/\s+/g, ' ')
      if (normalized.replace(/\D/g, '').length >= 8) {
        return normalized
      }
    }

    const solidDigits = candidateSource.match(/\b(\d{8,18})\b/)
    if (solidDigits) {
      return solidDigits[1]
    }

    const boundedToken = candidateSource.match(/^([A-Z0-9][A-Z0-9 -]{5,24})/i)
    if (boundedToken) {
      const clean = boundedToken[1].trim().replace(/\s+/g, ' ')
      if (clean.replace(/\D/g, '').length >= 6) return clean
    }
  }

  const flatClean = stripDatesAndTimes(String(text || '').replace(/\r?\n/g, ' '))
  const flatMatch = flatClean.match(/\bref(?:erence)?\s*(?:no\.?|number)?\s*[:#.-]?\s*(\d{3,5}(?:\s+\d{3,6}){1,4}|\d{8,18}|[A-Z0-9][A-Z0-9-]{5,20})\b/i)
  return flatMatch?.[1]?.trim().replace(/\s+/g, ' ') || ''
}

function extractLineCurrencyCandidate(line) {
  const withoutDates = stripDatesAndTimes(line)
  const currencyRegion = withoutDates.replace(/^.*?(?:total\s+amount\s+(?:sent|received)|total\s+(?:amount|paid)|(?:transfer|service|convenience)?\s*fee|amount)\s*[:=-]?\s*/i, '')
  const candidateSlice = currencyRegion.trim() || withoutDates

  // Match any numeric/currency candidate preserving broken commas/dots/spaces between digit groups (e.g. "1,00.00", "1.000.00", "1, 000.00", "1,000.00").
  const match = candidateSlice.match(/(?:₱|PHP\s*|Php\s*|P\s*)?(\d+(?:[,.\s]+\d+)*)/i)
  if (!match) return { found: false, ok: false }
  const token = match[1].trim()
  if (/\s/.test(token)) {
    return { found: true, ok: false, reason: 'AMBIGUOUS_SPACING', raw: token }
  }
  const parsed = parseStrictPesoToken(token)
  return { found: true, ...parsed }
}

/**
 * Extracts and cross-validates principal Amount, optional Fee, and Total Amount Sent/Received.
 * Never truncates comma-formatted values or picks inconsistent 1.00 vs 1000.00 candidates silently.
 */
export function extractReceiptAmounts(text) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)

  let amountCandidate = null
  let totalCandidate = null
  let feeCandidate = null
  let hasMalformedAmountLine = false

  for (const line of lines) {
    const isFeeLine = /\b(?:transfer|service|convenience)?\s*fee\b/i.test(line)
    const isTotalLine = /\btotal\s+(?:amount\s+(?:sent|received)|amount|paid)\b/i.test(line)
    const isAmountLine = !isFeeLine && !isTotalLine && /\bamount\b/i.test(line)

    if (!isFeeLine && !isTotalLine && !isAmountLine) continue

    const parsed = extractLineCurrencyCandidate(line)
    if (!parsed.found) continue

    if (!parsed.ok) {
      if (isAmountLine || isTotalLine) hasMalformedAmountLine = true
      continue
    }

    if (isFeeLine && !feeCandidate) {
      feeCandidate = parsed
    } else if (isTotalLine && !totalCandidate) {
      totalCandidate = parsed
    } else if (isAmountLine && !amountCandidate) {
      amountCandidate = parsed
    }
  }

  // Fallback for single unlabelled currency line if any contains '₱' and neither Amount/Total line matched.
  if (!amountCandidate && !totalCandidate && !hasMalformedAmountLine) {
    for (const line of lines) {
      if (!/₱|PHP\b/i.test(line) || /\bref/i.test(line)) continue
      const match = line.match(/(?:₱|PHP\s*)(\d+(?:[,.\s]+\d+)*)/i)
      if (!match) continue
      const candidate = /\s/.test(match[1]) ? { ok: false } : parseStrictPesoToken(match[1])
      if (candidate.ok) {
        amountCandidate = candidate
        break
      }
      hasMalformedAmountLine = true
    }
  }

  // Malformed separator on an amount/total line (e.g. "1,00.00" or "1.000.00") must be rejected for review.
  if (hasMalformedAmountLine) {
    return {
      amount: '',
      centavos: null,
      amountAmbiguous: true,
      fee: feeCandidate?.formatted || '',
      reason: AMOUNT_UNVERIFIED_MESSAGE,
    }
  }

  if (amountCandidate && totalCandidate) {
    const matchesDirect = amountCandidate.centavos === totalCandidate.centavos
    const matchesWithFee = feeCandidate && (amountCandidate.centavos + feeCandidate.centavos === totalCandidate.centavos)
    if (matchesDirect || matchesWithFee) {
      return {
        amount: amountCandidate.formatted,
        centavos: amountCandidate.centavos,
        amountAmbiguous: false,
        fee: feeCandidate?.formatted || '',
        reason: '',
      }
    }
    return {
      amount: '',
      centavos: null,
      amountAmbiguous: true,
      fee: feeCandidate?.formatted || '',
      reason: AMOUNT_UNVERIFIED_MESSAGE,
    }
  }

  const chosen = amountCandidate || totalCandidate
  if (!chosen) {
    return {
      amount: '',
      centavos: null,
      amountAmbiguous: false,
      fee: feeCandidate?.formatted || '',
      reason: '',
    }
  }

  return {
    amount: chosen.formatted,
    centavos: chosen.centavos,
    amountAmbiguous: false,
    fee: feeCandidate?.formatted || '',
    reason: '',
  }
}

function isReceiptBoilerplateLine(line) {
  return /express send|sent via|received via|gcash|amount|ref(?:erence)?\s*(?:no|number)?|total|date|download|share|transfer\s*fee|service\s*fee/i.test(line)
}

function parseCustomerName(text, { visuallyVerified = false } = {}) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const phoneIndex = lines.findIndex((line) => /(?:\+?63|0)\s*[\d][\d\s().-]{7,14}/.test(line))
  const boundaryIdx = phoneIndex >= 0
    ? phoneIndex
    : lines.findIndex((line) => /\bamount\b|\btotal\b|\bsent via\b|\breceived via\b/i.test(line))
  const region = boundaryIdx >= 0 ? lines.slice(0, boundaryIdx) : lines

  const candidates = [...region].reverse().filter((line) =>
    /[A-Za-z]/.test(line) &&
    !isReceiptBoilerplateLine(line) &&
    !/(?:₱|PHP)\s*[\d,.]+|\b\d{1,2}:\d{2}\s*(?:AM|PM)\b/i.test(line) &&
    !DATE_TIME_MONTH_FIRST.test(line) &&
    !DATE_TIME_DAY_FIRST.test(line),
  )

  const raw = candidates[0] || ''
  const normalized = normalizeMaskedCustomerName(raw)
  return {
    name: normalized.name,
    nameUncertain: visuallyVerified ? /[a-z]/.test(normalized.name.replace(/\*/g, '')) : normalized.nameUncertain,
  }
}

export function evaluateReceiptScan(parsed, { ocrConfidence = 100, nameUncertain = false, amountAmbiguous = false } = {}) {
  const uncertainFields = []
  const missingFields = []

  const strictAmount = parsed?.amount ? parseStrictPesoToken(parsed.amount) : { ok: false }
  const validAmount = strictAmount.ok && !amountAmbiguous
  if (!validAmount) {
    if (!parsed?.amount && !amountAmbiguous) missingFields.push('amount')
    uncertainFields.push('amount')
  }

  const refDigits = String(parsed?.reference || '').replace(/\D/g, '')
  const refHasMonth = new RegExp(`\\b(${MONTH_NAME_REGEX_PART})\\b`, 'i').test(String(parsed?.reference || ''))
  const validReference = Boolean(parsed?.reference) && refDigits.length >= 8 && !refHasMonth
  if (!validReference) {
    if (!parsed?.reference) missingFields.push('reference')
    uncertainFields.push('reference')
  }

  const validDate = Boolean(parsed?.transactionAt && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(parsed.transactionAt))
  if (!validDate) {
    missingFields.push('transactionAt')
    uncertainFields.push('transactionAt')
  }

  const nameStr = String(parsed?.name || '').trim()
  const hasLowercaseRemaining = /[a-z]/.test(nameStr.replace(/\*/g, ''))
  if (!nameStr || nameUncertain || hasLowercaseRemaining || ocrConfidence < 60) {
    if (!nameStr) missingFields.push('name')
    if (nameStr && (nameUncertain || hasLowercaseRemaining || ocrConfidence < 60)) {
      uncertainFields.push('name')
    }
  }

  if (!parsed?.phone) {
    missingFields.push('phone')
  }

  const uniqueUncertain = [...new Set(uncertainFields)]
  const complete = validAmount && validReference && validDate
  const confident = complete && uniqueUncertain.length === 0 && ocrConfidence >= 65

  return {
    complete,
    confident,
    amountAmbiguous: Boolean(amountAmbiguous || (parsed?.amount && !strictAmount.ok)),
    uncertainFields: uniqueUncertain,
    missingFields: [...new Set(missingFields)],
  }
}

export function parseGcashReceipt(text, options = {}) {
  const { name, nameUncertain } = parseCustomerName(text, { visuallyVerified: Boolean(options.visuallyVerified) })
  const phone = parsePhone(text)
  const amountResult = extractReceiptAmounts(text)
  const reference = parseReference(text)
  const { transactionDate, transactionTime, transactionAt } = parseReceiptDateTime(text)

  const parsed = {
    name,
    phone,
    amount: amountResult.amount,
    reference,
    transactionAt,
    ...(options.includeMeta ? {
      transactionDate,
      transactionTime,
      amountCentavos: amountResult.centavos,
      amountAmbiguous: amountResult.amountAmbiguous,
      nameUncertain,
    } : {}),
  }

  if (options.includeMeta) {
    parsed.evaluation = evaluateReceiptScan(parsed, {
      ocrConfidence: options.ocrConfidence ?? 100,
      nameUncertain,
      amountAmbiguous: amountResult.amountAmbiguous,
    })
  }

  return parsed
}

/**
 * Inspects rendered grayscale canvas pixels inside suspicious glyphs on candidate name lines.
 * Preserves OCR line breaks so layout parsing remains intact.
 * Uses local adaptive thresholding + center solidity + horizontal ink blob counting so
 * circular masking dots misread as lowercase 'e'/'o' become verified '*' without blind text guessing.
 */
export function refineOcrLinesWithCanvasPixels(ocrLines, imageData) {
  if (!Array.isArray(ocrLines) || !ocrLines.length || !imageData?.data || !imageData.width) return null
  const { data, width, height } = imageData

  const analyzeBoxDots = (bbox, capHeight) => {
    if (!bbox) return null
    const x0 = Math.max(0, Math.floor(bbox.x0))
    const y0 = Math.max(0, Math.floor(bbox.y0))
    const x1 = Math.min(width - 1, Math.ceil(bbox.x1))
    const y1 = Math.min(height - 1, Math.ceil(bbox.y1))
    const bw = x1 - x0
    const bh = y1 - y0
    if (bw < 3 || bh < 3) return null

    // Sample a 3px padded neighborhood for background luminance so tight symbol boxes around solid dots still see white paper contrast.
    const bgX0 = Math.max(0, x0 - 3)
    const bgY0 = Math.max(0, y0 - 3)
    const bgX1 = Math.min(width - 1, x1 + 3)
    const bgY1 = Math.min(height - 1, y1 + 3)
    let minL = 255
    let maxL = 0
    for (let y = bgY0; y <= bgY1; y += 1) {
      for (let x = bgX0; x <= bgX1; x += 1) {
        const lum = data[(y * width + x) * 4]
        if (lum < minL) minL = lum
        if (lum > maxL) maxL = lum
      }
    }
    if (maxL - minL < 24) return null
    const threshold = minL + (maxL - minL) * 0.45

    // Segment horizontal dark components inside the bbox so multi-dot clusters (e.g. "..." -> "eee") are counted accurately.
    const colDarkCounts = []
    for (let x = x0; x <= x1; x += 1) {
      let colDark = 0
      for (let y = y0; y <= y1; y += 1) {
        if (data[(y * width + x) * 4] <= threshold) colDark += 1
      }
      colDarkCounts.push(colDark)
    }

    const segments = []
    let segStart = -1
    for (let i = 0; i < colDarkCounts.length; i += 1) {
      if (colDarkCounts[i] > 0 && segStart === -1) segStart = i
      else if (colDarkCounts[i] === 0 && segStart !== -1) {
        segments.push([x0 + segStart, x0 + i - 1])
        segStart = -1
      }
    }
    if (segStart !== -1) segments.push([x0 + segStart, x1])
    if (!segments.length) return null

    // Check every segmented blob for solid circular dot morphology.
    for (const [sx0, sx1] of segments) {
      let sy0 = y1
      let sy1 = y0
      let totalDark = 0
      for (let y = y0; y <= y1; y += 1) {
        for (let x = sx0; x <= sx1; x += 1) {
          if (data[(y * width + x) * 4] <= threshold) {
            totalDark += 1
            if (y < sy0) sy0 = y
            if (y > sy1) sy1 = y
          }
        }
      }
      const sw = sx1 - sx0 + 1
      const sh = sy1 - sy0 + 1
      if (sw < 2 || sh < 2) return null
      const aspect = sw / sh
      if (aspect < 0.55 || aspect > 1.75) return null
      if (capHeight > 6 && sh > capHeight * 0.78) return null

      const cx0 = sx0 + Math.floor(sw * 0.25)
      const cx1 = sx0 + Math.ceil(sw * 0.75)
      const cy0 = sy0 + Math.floor(sh * 0.25)
      const cy1 = sy0 + Math.ceil(sh * 0.75)
      let centerDark = 0
      let centerTotal = 0
      for (let y = cy0; y <= Math.min(sy1, cy1); y += 1) {
        for (let x = cx0; x <= Math.min(sx1, cx1); x += 1) {
          centerTotal += 1
          if (data[(y * width + x) * 4] <= threshold) centerDark += 1
        }
      }
      const centerFill = centerDark / Math.max(1, centerTotal)
      const overallFill = totalDark / Math.max(1, sw * sh)
      if (centerFill < 0.62 || overallFill < 0.42) return null
    }

    return segments.length
  }

  let reachedBody = false
  let anyVisualFix = false
  const rebuiltLines = []

  for (const line of ocrLines) {
    const rawLine = String(line?.text || '').trim()
    if (!rawLine) continue
    if (/(?:\+?63|0)\s*[\d][\d\s().-]{7,14}/.test(rawLine) || /\b(?:sent via|received via|amount|total|ref)\b/i.test(rawLine)) {
      reachedBody = true
    }

    const words = Array.isArray(line?.words) ? line.words : []
    if (reachedBody || isReceiptBoilerplateLine(rawLine) || !words.length) {
      rebuiltLines.push(rawLine)
      continue
    }

    const upperHeights = words
      .flatMap((w) => w.symbols || [])
      .filter((s) => /^[A-Z]$/.test(String(s?.text || '')) && s?.bbox)
      .map((s) => s.bbox.y1 - s.bbox.y0)
    const capHeight = upperHeights.length ? Math.max(...upperHeights) : 0

    const rebuiltWords = []
    for (const word of words) {
      const wText = String(word?.text || '')
      const symbols = Array.isArray(word?.symbols) ? word.symbols : []
      if (!/[A-Z]/.test(wText) || !/[a-z·•●◦∙⚫.]/.test(wText) || !symbols.length) {
        rebuiltWords.push(wText)
        continue
      }

      let rebuilt = ''
      for (const sym of symbols) {
        const ch = String(sym?.text || '')
        if (/^[eoacsui·•●◦∙⚫]$/.test(ch)) {
          const verifiedCount = analyzeBoxDots(sym.bbox, capHeight)
          if (verifiedCount && verifiedCount >= 1) {
            rebuilt += '*'.repeat(verifiedCount)
            anyVisualFix = true
          } else {
            rebuilt += ch
          }
        } else {
          rebuilt += ch
        }
      }
      rebuiltWords.push(rebuilt)
    }
    rebuiltLines.push(rebuiltWords.join(' '))
  }

  return { text: rebuiltLines.join('\n'), visuallyVerified: anyVisualFix }
}

/**
 * Normalizes mobile/desktop camera captures using high-resolution grayscale conversion
 * and percentile-clipped center ROI contrast stretching so light gray commas and dots stay sharp.
 */
export function preprocessReceiptCanvas(sourceCanvas) {
  if (!sourceCanvas || typeof document === 'undefined') return null
  const srcW = sourceCanvas.width || 0
  const srcH = sourceCanvas.height || 0
  if (!srcW || !srcH) return null

  const targetW = Math.min(1600, Math.max(1080, srcW))
  const scale = targetW / srcW
  const targetH = Math.max(1, Math.round(srcH * scale))

  const out = document.createElement('canvas')
  out.width = targetW
  out.height = targetH
  const ctx = out.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(sourceCanvas, 0, 0, targetW, targetH)

  const img = ctx.getImageData(0, 0, targetW, targetH)
  const px = img.data
  const histogram = new Uint32Array(256)
  const roiX0 = Math.floor(targetW * 0.12)
  const roiX1 = Math.ceil(targetW * 0.88)
  const roiY0 = Math.floor(targetH * 0.1)
  const roiY1 = Math.ceil(targetH * 0.9)
  let roiCount = 0

  for (let y = 0; y < targetH; y += 1) {
    for (let x = 0; x < targetW; x += 1) {
      const idx = (y * targetW + x) * 4
      const lum = Math.round(0.299 * px[idx] + 0.587 * px[idx + 1] + 0.114 * px[idx + 2])
      px[idx] = lum
      px[idx + 1] = lum
      px[idx + 2] = lum
      if (x >= roiX0 && x <= roiX1 && y >= roiY0 && y <= roiY1) {
        histogram[lum] += 1
        roiCount += 1
      }
    }
  }

  let lowLum = 0
  let highLum = 255
  if (roiCount > 0) {
    const lowTarget = roiCount * 0.02
    const highTarget = roiCount * 0.98
    let acc = 0
    for (let i = 0; i < 256; i += 1) {
      acc += histogram[i]
      if (acc >= lowTarget) {
        lowLum = i
        break
      }
    }
    acc = 0
    for (let i = 0; i < 256; i += 1) {
      acc += histogram[i]
      if (acc >= highTarget) {
        highLum = i
        break
      }
    }
  }

  const span = Math.max(32, highLum - lowLum)
  for (let i = 0; i < px.length; i += 4) {
    const stretched = Math.max(0, Math.min(255, Math.round(((px[i] - lowLum) * 255) / span)))
    px[i] = stretched
    px[i + 1] = stretched
    px[i + 2] = stretched
  }
  ctx.putImageData(img, 0, 0)
  return { canvas: out, imageData: img }
}

export function computeCanvasSharpness(canvas) {
  if (!canvas?.getContext) return 0
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return 0
  const w = Math.min(320, canvas.width || 0)
  const h = Math.min(320, canvas.height || 0)
  if (!w || !h) return 0
  const data = ctx.getImageData(0, 0, w, h).data
  let diffSum = 0
  let count = 0
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const idx = (y * w + x) * 4
      const right = (y * w + (x + 1)) * 4
      const down = ((y + 1) * w + x) * 4
      diffSum += Math.abs(data[idx] - data[right]) + Math.abs(data[idx] - data[down])
      count += 2
    }
  }
  return count > 0 ? diffSum / count : 0
}

export function createReceiptStabilityTracker({ requiredMatches = 2 } = {}) {
  const history = []

  return {
    reset() {
      history.length = 0
    },
    push(scanResult) {
      if (!scanResult) return { stabilized: false, detected: false, best: null }
      const evalRes = scanResult.evaluation || evaluateReceiptScan(scanResult)
      const hasAnyReceiptSignal = Boolean(
        scanResult.amount || scanResult.reference || scanResult.transactionAt || scanResult.amountAmbiguous,
      )
      if (!hasAnyReceiptSignal) {
        return { stabilized: false, detected: false, best: history.at(-1) || null }
      }

      history.push(scanResult)
      if (history.length > 8) history.shift()

      const refKey = String(scanResult.reference || '').replace(/\s+/g, '')
      const parsedAmount = scanResult.amount ? parseStrictPesoToken(scanResult.amount) : { ok: false }

      // Never auto-finalize with an ambiguous, malformed, or magnitude-conflicting principal amount.
      const priorLargerMagnitude = parsedAmount.ok && history.some((prev) => {
        const p = prev.amount ? parseStrictPesoToken(prev.amount) : { ok: false }
        return p.ok && p.centavos >= parsedAmount.centavos * 10
      })

      const matchingFrames = evalRes.complete && !evalRes.amountAmbiguous && !priorLargerMagnitude
        ? history.filter((item) => {
            const itemEval = item.evaluation || evaluateReceiptScan(item)
            return (
              !itemEval.amountAmbiguous &&
              String(item.reference || '').replace(/\s+/g, '') === refKey &&
              item.amount === scanResult.amount &&
              item.transactionAt === scanResult.transactionAt
            )
          })
        : []

      if (matchingFrames.length >= requiredMatches) {
        const best = [...matchingFrames].sort((a, b) => (b.confidence || 0) - (a.confidence || 0))[0]
        return {
          stabilized: true,
          detected: true,
          best,
        }
      }

      const bestPartial = [...history].sort((a, b) => {
        const scoreA = (a.amount ? 2 : 0) + (a.reference ? 2 : 0) + (a.transactionAt ? 2 : 0) + (a.name ? 1 : 0) + ((a.confidence || 0) / 100)
        const scoreB = (b.amount ? 2 : 0) + (b.reference ? 2 : 0) + (b.transactionAt ? 2 : 0) + (b.name ? 1 : 0) + ((b.confidence || 0) / 100)
        return scoreB - scoreA
      })[0]

      return {
        stabilized: false,
        detected: hasAnyReceiptSignal,
        attempts: history.length,
        best: bestPartial,
      }
    },
  }
}

export async function createReceiptOcrSession({ onProgress = () => {} } = {}) {
  const { createWorker } = await import('tesseract.js')
  const worker = await createWorker('eng', 1, {
    logger: ({ status, progress }) => onProgress({ status, progress }),
  })
  let disposed = false

  return {
    async scanCanvas(sourceCanvas) {
      if (disposed || !sourceCanvas) return null
      const pre = preprocessReceiptCanvas(sourceCanvas)
      const target = pre?.canvas || sourceCanvas
      try {
        const result = await worker.recognize(target, {}, { text: true, blocks: true })
        const rawText = String(result?.data?.text || '')
        if (!rawText.trim()) return null

        let pixelRefined = null
        if (pre?.imageData && Array.isArray(result?.data?.blocks)) {
          const allLines = result.data.blocks.flatMap((b) =>
            (b.paragraphs || []).flatMap((p) => p.lines || []),
          )
          if (allLines.length) {
            pixelRefined = refineOcrLinesWithCanvasPixels(allLines, pre.imageData)
          }
        }

        const confidence = Number(result?.data?.confidence ?? 0)
        const baseParsed = parseGcashReceipt(rawText, { includeMeta: true, ocrConfidence: confidence })

        if (pixelRefined?.visuallyVerified && pixelRefined.text) {
          const refinedParsed = parseGcashReceipt(pixelRefined.text, {
            includeMeta: true,
            ocrConfidence: confidence,
            visuallyVerified: true,
          })
          if (refinedParsed.name) {
            baseParsed.name = refinedParsed.name
            baseParsed.nameUncertain = refinedParsed.nameUncertain
            baseParsed.evaluation = evaluateReceiptScan(baseParsed, {
              ocrConfidence: confidence,
              nameUncertain: refinedParsed.nameUncertain,
              amountAmbiguous: baseParsed.amountAmbiguous,
            })
          }
        }

        return {
          ...baseParsed,
          confidence,
          text: rawText,
        }
      } finally {
        if (pre?.canvas) {
          pre.canvas.width = 0
          pre.canvas.height = 0
        }
      }
    },
    async dispose() {
      if (disposed) return
      disposed = true
      await worker.terminate().catch(() => {})
    },
  }
}

export async function readGcashReceiptImage(file, onProgress = () => {}) {
  if (!file?.type.startsWith('image/')) throw new Error('Capture a GCash receipt image with the camera.')
  if (file.size > 15 * 1024 * 1024) throw new Error('Receipt images must be 15 MB or smaller.')

  const session = await createReceiptOcrSession({ onProgress })
  try {
    let source = file
    if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
      const bitmap = await createImageBitmap(file).catch(() => null)
      if (bitmap) {
        const canvas = document.createElement('canvas')
        canvas.width = bitmap.width
        canvas.height = bitmap.height
        canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
        bitmap.close?.()
        const scanned = await session.scanCanvas(canvas)
        canvas.width = 0
        canvas.height = 0
        if (!scanned) throw new Error('No text was found. Try a clearer receipt photo or enter the details manually.')
        return scanned
      }
    }

    const { createWorker } = await import('tesseract.js')
    const fallbackWorker = await createWorker('eng', 1, {
      logger: ({ status, progress }) => onProgress({ status, progress }),
    })
    try {
      const result = await fallbackWorker.recognize(source)
      if (!result.data.text.trim()) throw new Error('No text was found. Try a clearer receipt photo or enter the details manually.')
      return {
        ...parseGcashReceipt(result.data.text, {
          includeMeta: true,
          ocrConfidence: Number(result.data.confidence ?? 0),
        }),
        text: result.data.text,
      }
    } finally {
      await fallbackWorker.terminate()
    }
  } finally {
    await session.dispose()
  }
}
