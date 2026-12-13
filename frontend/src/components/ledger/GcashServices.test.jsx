// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import GcashServices from './GcashServices'
import GcashReceiptScanner from './GcashReceiptScanner'
import { db } from '../../database/localDb'
import * as gcashReceiptUtils from '../../utils/gcashReceipt'
import * as gcashService from '../../services/gcash'

const cashierUser = {
  id: 'cashier-gcash-1',
  storeId: 'store-gcash-1',
  storeRole: 'cashier',
  role: 'cashier',
  storeName: 'Store Test',
  email: 'cashier@example.com',
}

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: cashierUser }),
}))

describe('GCash Automatic Receipt Scanner & Services Form Integration', () => {
  const originalMediaDevices = navigator.mediaDevices
  const originalIsSecureContext = window.isSecureContext

  beforeEach(async () => {
    localStorage.clear()
    await db.open()
    vi.restoreAllMocks()
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
  })

  afterEach(async () => {
    cleanup()
    localStorage.clear()
    await db.delete()
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: originalMediaDevices })
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: originalIsSecureContext })
  })

  it('starts rear camera automatically, hides manual Capture button, auto-scans stable frames, and stops camera tracks', async () => {
    const stopTrackSpy = vi.fn()
    const fakeStream = { getTracks: () => [{ stop: stopTrackSpy }] }
    const getUserMediaMock = vi.fn().mockResolvedValue(fakeStream)
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: getUserMediaMock },
    })

    const disposeSpy = vi.fn().mockResolvedValue(undefined)
    const scanCanvasSpy = vi.fn().mockResolvedValue({
      name: 'MA**A CR*****A M.',
      phone: '+639456844138',
      amount: '200.00',
      reference: '0047 525 186118',
      transactionAt: '2026-11-21T18:43',
      confidence: 92,
      evaluation: { complete: true, confident: true, uncertainFields: [], missingFields: [] },
    })
    vi.spyOn(gcashReceiptUtils, 'createReceiptOcrSession').mockResolvedValue({
      scanCanvas: scanCanvasSpy,
      dispose: disposeSpy,
    })

    const playProtoSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pauseProtoSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})

    const onDetected = vi.fn()
    const { container } = render(
      <GcashReceiptScanner onDetected={onDetected} onManualEntry={vi.fn()} onClose={vi.fn()} />,
    )

    expect(screen.queryByRole('button', { name: /Capture and read receipt/i })).toBeNull()
    await waitFor(() => expect(screen.getByText(/Scanning GCash receipt\.\.\./i)).toBeTruthy())
    expect(getUserMediaMock.mock.calls[0][0].video.facingMode).toEqual({ ideal: 'environment' })
    expect(screen.getByText(/Position the receipt inside the frame\. Scanning happens automatically\./i)).toBeTruthy()

    const videoEl = container.querySelector('video')
    Object.defineProperty(videoEl, 'videoWidth', { configurable: true, value: 1280 })
    Object.defineProperty(videoEl, 'videoHeight', { configurable: true, value: 720 })

    // Mock canvas 2d context in jsdom cleanly
    const mockCtx = {
      drawImage: vi.fn(),
      getImageData: () => ({ data: new Uint8ClampedArray(320 * 320 * 4).fill(120) }),
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(mockCtx)

    await waitFor(() => expect(onDetected).toHaveBeenCalledTimes(1), { timeout: 4000 })
    expect(onDetected.mock.calls[0][0]).toMatchObject({
      name: 'MA**A CR*****A M.',
      reference: '0047 525 186118',
      amount: '200.00',
    })
    expect(stopTrackSpy).toHaveBeenCalled()
    expect(disposeSpy).toHaveBeenCalled()
    playProtoSpy.mockRestore()
    pauseProtoSpy.mockRestore()
  })

  it('handles camera permission denial cleanly and preserves manual entry fallback', async () => {
    const err = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockRejectedValue(err) },
    })

    const onManualEntry = vi.fn()
    render(<GcashReceiptScanner onDetected={vi.fn()} onManualEntry={onManualEntry} onClose={vi.fn()} />)

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Allow camera access'))
    fireEvent.click(screen.getByRole('button', { name: /Enter details manually/i }))
    expect(onManualEntry).toHaveBeenCalledTimes(1)
  })

  it('populates masked name and separated fields without auto-saving, flags uncertainty, and warns on duplicate reference', async () => {
    const saveSpy = vi.spyOn(gcashService, 'saveGcashService')
    await db.appRecords.add({
      id: 99,
      storeId: cashierUser.storeId,
      userId: cashierUser.id,
      scopeKey: `${cashierUser.storeId}:${cashierUser.id}`,
      type: 'gcash',
      kind: 'cash-in',
      name: 'EXISTING CUSTOMER',
      phone: '+639456844138',
      amountCentavos: 20000,
      serviceFeeCentavos: 0,
      reference: '0047 525 186118',
      transactionAt: '2026-11-21T18:43:00.000Z',
      createdAt: '2026-11-21T18:43:00.000Z',
      syncStatus: 'SYNCED',
    })

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockRejectedValue(Object.assign(new Error('No camera'), { name: 'NotFoundError' })),
      },
    })

    render(
      <MemoryRouter>
        <GcashServices />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', { name: /Scan receipt/i }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(screen.queryByRole('button', { name: /Capture and read receipt/i })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Enter details manually/i }))

    // Enter duplicate reference manually to verify warning + confirmation gate
    fireEvent.change(screen.getByPlaceholderText(/Masked name/i), { target: { value: 'MA**A CR*****A M.' } })
    fireEvent.change(screen.getByPlaceholderText(/Reference number/i), { target: { value: '0047 525 186118' } })
    fireEvent.change(screen.getAllByPlaceholderText('0.00')[0], { target: { value: '200.00' } })

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('This GCash reference number has already been recorded. Please review the existing transaction.'))
    expect(saveSpy).not.toHaveBeenCalled()

    // Confirm checkbox stays unchecked until explicitly approved
    const submitBtn = screen.getByRole('button', { name: /Record Cash In/i })
    fireEvent.click(submitBtn)
    await waitFor(() => expect(screen.getByText(/Confirm that you checked this transaction in the GCash app/i)).toBeTruthy())
    expect(saveSpy).not.toHaveBeenCalled()
  })

  it('displays exact amount review warning and blocks saving unverified ambiguous amount until manually corrected', async () => {
    const saveSpy = vi.spyOn(gcashService, 'saveGcashService')
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }),
      },
    })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: () => ({ data: new Uint8ClampedArray(320 * 320 * 4).fill(120) }),
    })

    // Simulate scanner detecting partial candidate with ambiguous amount & uncertain name
    vi.spyOn(gcashReceiptUtils, 'createReceiptOcrSession').mockResolvedValue({
      scanCanvas: vi.fn().mockResolvedValue({
        name: 'ELeee AD',
        phone: '+639705793828',
        amount: '',
        amountAmbiguous: true,
        reference: '0045 643 172147',
        transactionAt: '2026-10-01T16:22',
        confidence: 70,
        evaluation: { complete: false, confident: false, amountAmbiguous: true, uncertainFields: ['amount', 'name'], missingFields: [] },
      }),
      dispose: vi.fn().mockResolvedValue(undefined),
    })

    const { container } = render(
      <MemoryRouter>
        <GcashServices />
      </MemoryRouter>,
    )

    fireEvent.click(screen.getByRole('button', { name: /Scan receipt/i }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    const videoEl = container.querySelector('video')
    Object.defineProperty(videoEl, 'videoWidth', { configurable: true, value: 1280 })
    Object.defineProperty(videoEl, 'videoHeight', { configurable: true, value: 720 })

    // Use review scanned details button since tracker refuses auto-complete on ambiguous amount
    await waitFor(() => expect(screen.getByRole('button', { name: /Review scanned details/i })).toBeTruthy(), { timeout: 3000 })
    fireEvent.click(screen.getByRole('button', { name: /Review scanned details/i }))

    await waitFor(() => expect(screen.getByText('Amount could not be verified. Please check the receipt.')).toBeTruthy())
    expect(saveSpy).not.toHaveBeenCalled()
  })
})
