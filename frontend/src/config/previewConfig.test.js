import { describe, expect, it } from 'vitest'
import { getPreviewConfig, TEST_SUPABASE_URL } from './previewConfig'

describe('frontend-only preview configuration', () => {
  it('allows only an explicitly enabled TEST preview with hosted business operations off', () => {
    expect(getPreviewConfig({
      VITE_GROSARI_PREVIEW: 'true',
      VITE_SUPABASE_URL: TEST_SUPABASE_URL,
    })).toMatchObject({ safeToPreview: true, syncEnabled: false, hostedBusinessEnabled: false })
  })

  it('fails closed for production URLs, missing flags, or hosted business enablement', () => {
    expect(getPreviewConfig({ VITE_SUPABASE_URL: TEST_SUPABASE_URL }).safeToPreview).toBe(false)
    expect(getPreviewConfig({ VITE_GROSARI_PREVIEW: 'true', VITE_SUPABASE_URL: 'https://production.supabase.co' }).safeToPreview).toBe(false)
    expect(getPreviewConfig({ VITE_GROSARI_PREVIEW: 'true', VITE_SUPABASE_URL: TEST_SUPABASE_URL, VITE_ENABLE_HOSTED_BUSINESS_OPERATIONS: 'true' }).safeToPreview).toBe(false)
  })

  it('does not claim local data is synchronized or backed up', () => {
    expect(getPreviewConfig({ VITE_GROSARI_PREVIEW: 'true', VITE_SUPABASE_URL: TEST_SUPABASE_URL })).toMatchObject({ dataSource: 'IndexedDB (local device)', syncEnabled: false })
  })
})
