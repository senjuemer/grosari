// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  isValidGcashReference13,
  normalizeScannedGcashReference,
  parseGcashReceiptText,
  preprocessGcashReceiptCanvas,
} from './gcashReceiptParser'

describe('gcashReceiptParser & Canvas preprocessing', () => {
  it('normalizes OCR digit confusions and validates 13-digit GCash references', () => {
    expect(normalizeScannedGcashReference('Ref. No. 1O23 4567 89O12')).toBe('1023456789012')
    expect(normalizeScannedGcashReference('0012-3456-78901')).toBe('0012345678901')
    expect(isValidGcashReference13('9012 3456 78901')).toBe(true)
    expect(isValidGcashReference13('12345')).toBe(false)
  })

  it('parses Express Send template with masked sender, ₱ amount, 13-digit ref, and Dec 13 timestamp', () => {
    const raw = `
      Express Send
      MA*** A.
      +63 917 123 4567
      Sent via GCash
      Amount
      ₱ 250.00
      Total Amount Sent ₱250.00
      Ref. No. 9012 3456 78901
      Dec 13, 2026 10:18 AM
    `
    const now = new Date(2026, 11, 13, 10, 25, 0) // Dec 13, 2026 10:25 AM
    const parsed = parseGcashReceiptText(raw, { expectedTotalCentavos: 25000, now })

    expect(parsed.senderName).toBe('MA*** A.')
    expect(parsed.normalizedReference).toBe('9012345678901')
    expect(parsed.isValid13Digit).toBe(true)
    expect(parsed.referenceConfidence).toBe('high')
    expect(parsed.amountCentavos).toBe(25000)
    expect(parsed.amountMismatch).toBe(false)
    expect(parsed.transactionAt).toBe('2026-12-13T10:18')
    expect(parsed.isStale).toBe(false)
    expect(parsed.isDifferentDate).toBe(false)
  })

  it('parses numeric MM/DD/YYYY timestamps, full sender names, amount mismatch & stale warning (>30 min)', () => {
    const raw = `
      Send Money Receipt
      Sender: JUAN DELA CRUZ
      Amount PHP 180.00
      Reference No: 5001 2222 33334
      12/13/2026 09:10 AM
    `
    const now = new Date(2026, 11, 13, 10, 30, 0) // 80 minutes later
    const parsed = parseGcashReceiptText(raw, { expectedTotalCentavos: 20000, now })

    expect(parsed.senderName).toBe('JUAN DELA CRUZ')
    expect(parsed.normalizedReference).toBe('5001222233334')
    expect(parsed.isValid13Digit).toBe(true)
    expect(parsed.amountCentavos).toBe(18000)
    expect(parsed.amountMismatch).toBe(true)
    expect(parsed.amountDiffCentavos).toBe(-2000)
    expect(parsed.transactionAt).toBe('2026-12-13T09:10')
    expect(parsed.isStale).toBe(true)
    expect(parsed.ageMinutes).toBe(80)
    expect(parsed.warnings.some((w) => /does not match sale total due/i.test(w))).toBe(true)
  })

  it('flags different receipt date warnings cleanly', () => {
    const raw = `
      QR Payment
      Ref No. 1112 2233 44556
      ₱ 100.00
      Dec 12, 2026 08:00 AM
    `
    const now = new Date(2026, 11, 13, 10, 0, 0)
    const parsed = parseGcashReceiptText(raw, { expectedTotalCentavos: 10000, now })
    expect(parsed.isDifferentDate).toBe(true)
    expect(parsed.warnings.some((w) => /different|today/i.test(w))).toBe(true)
  })

  it('preprocesses dark-mode canvas by upscaling, converting to grayscale, inverting, and sharpening', () => {
    // Minimal 2D canvas mock in jsdom
    const darkPixels = new Uint8ClampedArray([
      20, 20, 20, 255, 25, 25, 25, 255, 20, 20, 20, 255,
      25, 25, 25, 255, 220, 220, 220, 255, 25, 25, 25, 255,
      20, 20, 20, 255, 25, 25, 25, 255, 20, 20, 20, 255,
    ])
    const putImageData = vi.fn()
    const fakeCtx = {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: new Uint8ClampedArray(darkPixels), width: 3, height: 3 })),
      putImageData,
    }
    const fakeOutCanvas = {
      width: 3,
      height: 3,
      getContext: vi.fn(() => fakeCtx),
    }
    vi.spyOn(document, 'createElement').mockImplementation(() => fakeOutCanvas)

    const srcCanvas = { width: 3, height: 3 }
    const pre = preprocessGcashReceiptCanvas(srcCanvas, { targetWidth: 3 })
    expect(pre).toBeTruthy()
    expect(pre.isDarkMode).toBe(true)
    expect(putImageData).toHaveBeenCalled()
  })
})
