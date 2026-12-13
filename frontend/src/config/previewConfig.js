export const TEST_SUPABASE_URL = 'https://vxwhzjvgeymgvzmfpgyg.supabase.co'

function trim(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function getPreviewConfig(environment = import.meta.env) {
  const previewEnabled = trim(environment.VITE_GROSARI_PREVIEW) === 'true'
  const supabaseUrl = trim(environment.VITE_SUPABASE_URL).replace(/\/$/, '')
  const testProject = import.meta.env.MODE !== 'production' && supabaseUrl === TEST_SUPABASE_URL
  const hostedBusinessEnabled = trim(environment.VITE_ENABLE_HOSTED_BUSINESS_OPERATIONS) === 'true'
  return Object.freeze({
    previewEnabled,
    testProject,
    safeToPreview: previewEnabled && testProject && !hostedBusinessEnabled,
    hostedBusinessEnabled,
    syncEnabled: false,
    dataSource: 'IndexedDB (local device)',
  })
}

export const previewConfig = getPreviewConfig()
