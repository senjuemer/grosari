// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import PhoneScanner from './PhoneScanner'
import * as scannerRelay from '../services/scannerRelay'

const authMock = vi.hoisted(() => ({
  user: { id: 'u1', storeId: 'store-1', storeName: 'Test Store', storeRole: 'cashier' },
  getAccessToken: async () => 'tok-1',
}))

vi.mock('../context/AuthContext', () => ({
  useAuth: () => authMock,
}))

vi.mock('@zxing/browser', () => ({
  BrowserMultiFormatReader: class {
    async decodeFromVideoElement() {
      return { stop: vi.fn() }
    }
  },
}))

describe('PhoneScanner MediaStream lifecycle', () => {
  const originalMediaDevices = navigator.mediaDevices
  const originalIsSecureContext = window.isSecureContext

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(scannerRelay, 'fetchScannerCatalog').mockResolvedValue({ ok: true, products: [] })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true })
  })

  afterEach(() => {
    cleanup()
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: originalMediaDevices })
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: originalIsSecureContext })
  })

  it('stops all MediaStream tracks on unmount and when unmounted before getUserMedia resolves', async () => {
    const stopA = vi.fn()
    const streamA = { getTracks: () => [{ stop: stopA }] }
    const stopB = vi.fn()
    const streamB = { getTracks: () => [{ stop: stopB }] }

    let resolveSecond
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(streamA)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve }))

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    })

    const first = render(
      <MemoryRouter>
        <PhoneScanner />
      </MemoryRouter>,
    )
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1))
    first.unmount()
    expect(stopA).toHaveBeenCalled()

    const second = render(
      <MemoryRouter>
        <PhoneScanner />
      </MemoryRouter>,
    )
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2))
    second.unmount()
    resolveSecond(streamB)
    await waitFor(() => expect(stopB).toHaveBeenCalled())
  })
})
