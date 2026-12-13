import { afterEach, describe, expect, it, vi } from 'vitest'
import { categories, loadCustomCategories, saveCustomCategory } from './categories'

describe('custom product categories', () => {
  const savedValues = new Map()
  const scopeKey = 'store-a:user-a'

  afterEach(() => {
    savedValues.clear()
    vi.unstubAllGlobals()
  })

  it('saves and reloads a category added through Others', () => {
    vi.stubGlobal('localStorage', {
      getItem: (key) => savedValues.get(key) || null,
      setItem: (key, value) => savedValues.set(key, value),
    })

    expect(saveCustomCategory('  Fresh Produce  ', scopeKey)).toEqual(['Fresh Produce'])
    expect(loadCustomCategories(scopeKey)).toEqual(['Fresh Produce'])
  })

  it('does not duplicate built-in or existing categories', () => {
    vi.stubGlobal('localStorage', {
      getItem: (key) => savedValues.get(key) || null,
      setItem: (key, value) => savedValues.set(key, value),
    })

    saveCustomCategory('Fresh Produce', scopeKey)
    expect(saveCustomCategory('Fresh Produce', scopeKey)).toEqual(['Fresh Produce'])
    expect(saveCustomCategory('Rice', scopeKey)).toEqual(['Fresh Produce'])
    expect(categories).toContain('Others')
  })
})
