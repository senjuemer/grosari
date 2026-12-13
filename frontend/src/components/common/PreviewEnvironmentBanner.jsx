import { previewConfig } from '../../config/previewConfig'

export default function PreviewEnvironmentBanner() {
  if (!previewConfig.previewEnabled) return null
  const safe = previewConfig.safeToPreview
  return <div role="status" className={`border-b px-4 py-2 text-center text-xs font-bold ${safe ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-rose-200 bg-rose-50 text-rose-900'}`}>
    {safe ? 'TEST DEMO — local IndexedDB data only. Cloud business writes, synchronization, and backup are disabled.' : 'PREVIEW CONFIGURATION BLOCKED — verify the TEST project and keep hosted business operations disabled.'}
  </div>
}
