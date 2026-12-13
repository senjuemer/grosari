import { getLocalScope } from '../database/localScope'

const SETTINGS_KEY = 'sari-pos-settings'
const PAPER_WIDTH_KEY = 'grosari:printer-paper-width'

function scopedSettingsKey(user) {
  const { scopeKey } = getLocalScope(user)
  return `${SETTINGS_KEY}:${scopeKey}`
}

export function getStoreSettings(user) {
  const key = scopedSettingsKey(user)
  try {
    const saved = localStorage.getItem(key)
    return saved ? JSON.parse(saved) : {}
  } catch {
    return {}
  }
}

export function saveStoreSettings(user, settings) {
  localStorage.setItem(scopedSettingsKey(user), JSON.stringify(settings))
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('grosari:settings-updated', { detail: settings }))
  }
}

export function getPrinterPaperWidthSetting(user) {
  try {
    if (user?.storeId && user?.id) {
      const stored = localStorage.getItem(`${PAPER_WIDTH_KEY}:${user.storeId}:${user.id}`)
      return stored === '58' || stored === '80' ? stored : '80'
    }
    const fallback = localStorage.getItem(`${PAPER_WIDTH_KEY}:default`) || localStorage.getItem(PAPER_WIDTH_KEY)
    return fallback === '58' || fallback === '80' ? fallback : '80'
  } catch {
    return '80'
  }
}

export function savePrinterPaperWidthSetting(user, width) {
  const safeWidth = width === '58' ? '58' : '80'
  try {
    if (user?.storeId && user?.id) {
      localStorage.setItem(`${PAPER_WIDTH_KEY}:${user.storeId}:${user.id}`, safeWidth)
    } else {
      localStorage.setItem(`${PAPER_WIDTH_KEY}:default`, safeWidth)
    }
  } catch {
    /* ignore storage quota failures */
  }
  return safeWidth
}
