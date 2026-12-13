import { beforeEach, describe, expect, it } from 'vitest'
import {
  getPrinterPaperWidthSetting,
  getStoreSettings,
  savePrinterPaperWidthSetting,
  saveStoreSettings,
} from './storeSettings'

const firstUser = { id: 'user-a', storeId: 'store-a', storeRole: 'owner' }
const secondUser = { id: 'user-b', storeId: 'store-a', storeRole: 'cashier' }

describe('account-scoped store settings', () => {
  beforeEach(() => localStorage.clear())

  it('does not expose another account or legacy unscoped receipt settings', () => {
    localStorage.setItem('sari-pos-settings', JSON.stringify({ storeName: 'Legacy Store' }))
    saveStoreSettings(firstUser, { storeName: 'Store A' })

    expect(getStoreSettings(firstUser)).toEqual({ storeName: 'Store A' })
    expect(getStoreSettings(secondUser)).toEqual({})
  })

  it('keeps printer paper width preference isolated per account and store', () => {
    localStorage.setItem('grosari:printer-paper-width', '58')
    savePrinterPaperWidthSetting(firstUser, '58')

    expect(getPrinterPaperWidthSetting(firstUser)).toBe('58')
    expect(getPrinterPaperWidthSetting(secondUser)).toBe('80')

    savePrinterPaperWidthSetting(secondUser, '58')
    savePrinterPaperWidthSetting(firstUser, '80')
    expect(getPrinterPaperWidthSetting(firstUser)).toBe('80')
    expect(getPrinterPaperWidthSetting(secondUser)).toBe('58')
  })

  it('requires a verified account and store to read or save settings', () => {
    expect(() => getStoreSettings(null)).toThrow('verified active account and store')
    expect(() => saveStoreSettings(null, {})).toThrow('verified active account and store')
  })
})
