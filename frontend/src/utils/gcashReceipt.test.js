import { describe, expect, it } from 'vitest'
import {
  createReceiptStabilityTracker,
  evaluateReceiptScan,
  extractReceiptAmounts,
  normalizeMaskedCustomerName,
  parseGcashReceipt,
  parseStrictPesoToken,
  refineOcrLinesWithCanvasPixels,
} from './gcashReceipt'

describe('GCash receipt OCR parsing, strict currency validation, masking detection & stability', () => {
  it('converts EL...A D. to EL***A D. while preserving legitimate initial periods and case', () => {
    const receipt = parseGcashReceipt(`Express Send
EL...A D.
+63 970 579 3828
Sent via GCash
Amount 250.00
Total Amount Sent ₱250.00
Ref No. 0045 643 172147
Oct 01, 2026 4:22 PM`, { includeMeta: true })

    expect(receipt.name).toBe('EL***A D.')
    expect(receipt.phone).toBe('+639705793828')
    expect(receipt.amount).toBe('250.00')
    expect(receipt.reference).toBe('0045 643 172147')
    expect(receipt.transactionAt).toBe('2026-10-01T16:22')
    expect(receipt.evaluation.confident).toBe(true)
    expect(receipt.evaluation.uncertainFields).toEqual([])
  })

  it('converts bullet masks MA••A CR•••••A M. and JU••• D. cleanly and never converts dots to invented letters', () => {
    const receipt1 = parseGcashReceipt(`Express Send
MA••A CR•••••A M.
+63 945 684 4138
Total Amount Sent ₱200.00
Ref No. 0047 525 186118 Nov 21, 2026 6:43 PM`, { includeMeta: true })

    expect(receipt1.name).toBe('MA**A CR*****A M.')
    expect(receipt1.phone).toBe('+639456844138')
    expect(receipt1.amount).toBe('200.00')
    expect(receipt1.reference).toBe('0047 525 186118')
    expect(receipt1.transactionAt).toBe('2026-11-21T18:43')
    expect(receipt1.evaluation.confident).toBe(true)

    const receipt2 = parseGcashReceipt(`JU••• D.
0945 684 4138
Amount ₱1,250.50
Reference: 0009 112 445566
November 21, 2026
6:43 PM`, { includeMeta: true })
    expect(receipt2.name).toBe('JU*** D.')
    expect(receipt2.amount).toBe('1250.50')
    expect(receipt2.reference).toBe('0009 112 445566')
    expect(receipt2.transactionAt).toBe('2026-11-21T18:43')
  })

  it('flags uncertain OCR names like ELeee AD without blindly replacing lowercase e via text regex', () => {
    const rawCheck = normalizeMaskedCustomerName('ELeee AD')
    expect(rawCheck.name).toBe('ELeee AD')
    expect(rawCheck.nameUncertain).toBe(true)

    const receipt = parseGcashReceipt(`Express Send
ELeee AD
+63 970 579 3828
Amount ₱1,000.00
Total Amount Sent ₱1,000.00
Ref No. 0045 643 172147
Oct 01, 2026 4:22 PM`, { includeMeta: true })

    expect(receipt.name).toBe('ELeee AD')
    expect(receipt.amount).toBe('1000.00')
    expect(receipt.evaluation.confident).toBe(false)
    expect(receipt.evaluation.uncertainFields).toContain('name')
  })

  it('uses visual canvas dot morphology while preserving OCR line breaks when refining dot glyphs misread as e', () => {
    const width = 120
    const height = 80
    const data = new Uint8ClampedArray(width * height * 4).fill(255)
    // Paint 3 solid circular dots inside y=[12..19], x=[20..26], [30..36], [40..46]
    const dotBoxes = [
      { x0: 20, y0: 12, x1: 26, y1: 18 },
      { x0: 30, y0: 12, x1: 36, y1: 18 },
      { x0: 40, y0: 12, x1: 46, y1: 18 },
    ]
    for (const b of dotBoxes) {
      for (let y = b.y0; y <= b.y1; y += 1) {
        for (let x = b.x0; x <= b.x1; x += 1) {
          const idx = (y * width + x) * 4
          data[idx] = 20
          data[idx + 1] = 20
          data[idx + 2] = 20
        }
      }
    }

    const refined = refineOcrLinesWithCanvasPixels([
      { text: 'Express Send', words: [] },
      {
        text: 'ELeeeA D.',
        words: [
          {
            text: 'ELeeeA',
            symbols: [
              { text: 'E', bbox: { x0: 4, y0: 4, x1: 10, y1: 20 } },
              { text: 'L', bbox: { x0: 12, y0: 4, x1: 18, y1: 20 } },
              { text: 'e', bbox: dotBoxes[0] },
              { text: 'e', bbox: dotBoxes[1] },
              { text: 'e', bbox: dotBoxes[2] },
              { text: 'A', bbox: { x0: 48, y0: 4, x1: 55, y1: 20 } },
            ],
          },
          { text: 'D.', symbols: [{ text: 'D', bbox: { x0: 60, y0: 4, x1: 68, y1: 20 } }, { text: '.' }] },
        ],
      },
      { text: '+63 970 579 3828', words: [] },
      { text: 'Total Amount Sent ₱1,000.00', words: [] },
      { text: 'Ref No. 0045 643 172147', words: [] },
      { text: 'Oct 01, 2026 4:22 PM', words: [] },
    ], { data, width, height })

    expect(refined.visuallyVerified).toBe(true)
    const parsed = parseGcashReceipt(refined.text, { includeMeta: true, visuallyVerified: true })
    expect(parsed.name).toBe('EL***A D.')
    expect(parsed.amount).toBe('1000.00')
    expect(parsed.evaluation.confident).toBe(true)
  })

  it('strictly parses 1.00, 100.00, 1,000.00, 10,000.00, 100,000.00 and rejects ambiguous formats like 1,00.00 or 1.000.00', () => {
    expect(parseStrictPesoToken('₱1.00')).toMatchObject({ ok: true, centavos: 100, formatted: '1.00' })
    expect(parseStrictPesoToken('₱100.00')).toMatchObject({ ok: true, centavos: 10000, formatted: '100.00' })
    expect(parseStrictPesoToken('₱1,000.00')).toMatchObject({ ok: true, centavos: 100000, formatted: '1000.00' })
    expect(parseStrictPesoToken('₱10,000.00')).toMatchObject({ ok: true, centavos: 1000000, formatted: '10000.00' })
    expect(parseStrictPesoToken('₱100,000.00')).toMatchObject({ ok: true, centavos: 10000000, formatted: '100000.00' })

    expect(parseStrictPesoToken('1,00.00').ok).toBe(false)
    expect(parseStrictPesoToken('1.000.00').ok).toBe(false)
    expect(parseStrictPesoToken('1,000,00.00').ok).toBe(false)

    const ambiguousReceipt = parseGcashReceipt(`MA**A CR*****A M.
+63 945 684 4138
Amount 1,00.00
Ref No. 0047 525 186118
Nov 21, 2026 6:43 PM`, { includeMeta: true })

    expect(ambiguousReceipt.amount).toBe('')
    expect(ambiguousReceipt.evaluation.amountAmbiguous).toBe(true)
    expect(ambiguousReceipt.evaluation.complete).toBe(false)
    expect(ambiguousReceipt.evaluation.uncertainFields).toContain('amount')
  })

  it('cross-checks Amount and Total Amount Sent and blocks contradictory 1000.00 vs 1.00 readings', () => {
    const consistent = extractReceiptAmounts(`Amount 1,000.00\nTotal Amount Sent ₱1,000.00`)
    expect(consistent).toMatchObject({ amount: '1000.00', centavos: 100000, amountAmbiguous: false })

    const withFee = extractReceiptAmounts(`Amount 1,000.00\nTransfer Fee 15.00\nTotal Amount Sent ₱1,015.00`)
    expect(withFee).toMatchObject({ amount: '1000.00', centavos: 100000, fee: '15.00', amountAmbiguous: false })

    const contradictory = extractReceiptAmounts(`Amount ₱1,000.00\nTotal Amount Sent ₱1.00`)
    expect(contradictory.amount).toBe('')
    expect(contradictory.amountAmbiguous).toBe(true)
  })

  it('never finalizes stability tracker on ambiguous or magnitude-reduced amounts', () => {
    const tracker = createReceiptStabilityTracker({ requiredMatches: 2 })
    const frameGood = {
      name: 'EL***A D.',
      phone: '+639705793828',
      amount: '1000.00',
      reference: '0047 525 186118',
      transactionAt: '2026-11-21T18:43',
      confidence: 88,
      evaluation: evaluateReceiptScan({
        name: 'EL***A D.',
        phone: '+639705793828',
        amount: '1000.00',
        reference: '0047 525 186118',
        transactionAt: '2026-11-21T18:43',
      }, { ocrConfidence: 88 }),
    }
    const frameTruncated = {
      ...frameGood,
      amount: '1.00',
      evaluation: evaluateReceiptScan({ ...frameGood, amount: '1.00' }, { ocrConfidence: 88 }),
    }

    expect(tracker.push(frameGood).stabilized).toBe(false)
    // Magnitude-reduced 1.00 frame after seeing 1000.00 must NOT stabilize as 1.00
    expect(tracker.push(frameTruncated).stabilized).toBe(false)
    expect(tracker.push(frameTruncated).stabilized).toBe(false)

    // Ambiguous frame alone also never stabilizes
    const ambigTracker = createReceiptStabilityTracker({ requiredMatches: 2 })
    const ambigFrame = {
      name: 'EL***A D.',
      phone: '+639705793828',
      amount: '',
      amountAmbiguous: true,
      reference: '0047 525 186118',
      transactionAt: '2026-11-21T18:43',
      evaluation: evaluateReceiptScan({
        name: 'EL***A D.',
        phone: '+639705793828',
        amount: '',
        reference: '0047 525 186118',
        transactionAt: '2026-11-21T18:43',
      }, { ocrConfidence: 90, amountAmbiguous: true }),
    }
    expect(ambigTracker.push(ambigFrame).stabilized).toBe(false)
    expect(ambigTracker.push(ambigFrame).stabilized).toBe(false)
  })

  it('leaves fields blank when missing rather than fabricating defaults', () => {
    expect(parseGcashReceipt('Express Send\nSent via GCash')).toEqual({
      name: '',
      phone: '',
      amount: '',
      reference: '',
      transactionAt: '',
    })
  })
})
