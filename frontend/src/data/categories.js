export const categories = ['All Products', 'Rice', 'Snacks', 'Drinks', 'Coffee', 'Canned Goods', 'Noodles', 'Toiletries', 'Household', 'Others']

const CUSTOM_CATEGORIES_KEY = 'sari-pos-custom-categories'

function storageKey(scopeKey) {
  if (!scopeKey) return null
  return `${CUSTOM_CATEGORIES_KEY}:${scopeKey}`
}

export function loadCustomCategories(scopeKey) {
  const key = storageKey(scopeKey)
  if (!key) return []
  const saved = localStorage.getItem(key)
  if (!saved) return []

  const parsed = JSON.parse(saved)
  if (!Array.isArray(parsed)) return []

  return [...new Set(parsed
    .filter((category) => typeof category === 'string')
    .map((category) => category.trim())
    .filter((category) => category && !categories.includes(category)))]
}

export function saveCustomCategory(category, scopeKey) {
  const key = storageKey(scopeKey)
  if (!key) throw new Error('A verified active account and store are required for local categories.')
  const normalized = category.trim()
  const customCategories = loadCustomCategories(scopeKey)

  if (!normalized || categories.includes(normalized) || customCategories.includes(normalized)) {
    return customCategories
  }

  const nextCategories = [...customCategories, normalized]
  localStorage.setItem(key, JSON.stringify(nextCategories))
  return nextCategories
}
