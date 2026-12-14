const ERROR_GUIDES = {
  SNAPSHOT_CONTENT_CONFLICT: {
    title: 'Cloud snapshot conflicted with cached stock records',
    explanation: 'The cached local inventory metadata disagreed with the latest cloud snapshot at the same stock version.',
    action: 'Click Retry synchronization to re-reconcile with the latest confirmed server snapshot. No local sales will be deleted.',
  },
  STALE_SNAPSHOT: {
    title: 'Cloud snapshot was older than local cache',
    explanation: 'A delayed or out-of-order server snapshot arrived after a newer update was already cached.',
    action: 'Retry synchronization in a few seconds to pull the newest server snapshot.',
  },
  SALE_EVIDENCE_CONFLICT: {
    title: 'Transaction record mismatch detected',
    explanation: 'A cloud transaction did not match the locally stored payment or line-item totals.',
    action: 'Review the flagged operation in Sync Center before retrying.',
  },
  STOCK_CONFLICT: {
    title: 'Insufficient cloud stock for queued sale',
    explanation: 'Available store inventory changed on another device before this offline sale synchronized.',
    action: 'Review the flagged sale below, reconcile store stock in Inventory, and add a review note if needed.',
  },
  DEVICE_REVOKED: {
    title: 'Terminal registration needs refresh',
    explanation: 'This device registration is inactive or expired on the store account.',
    action: 'Click Retry synchronization to re-authorize this terminal automatically.',
  },
  AUTH_REQUIRED: {
    title: 'Session authentication expired',
    explanation: 'Your login session expired. Please sign out and sign in again to finish syncing.',
    action: 'Sign out and sign in again, then tap Sync Now.',
  },
  SESSION_EXPIRED: {
    title: 'Session authentication expired',
    explanation: 'Your login session expired. Please sign out and sign in again to finish syncing.',
    action: 'Sign out and sign in again, then tap Sync Now.',
  },
  STORE_ACCESS_DENIED: {
    title: 'Store access permission denied',
    explanation: 'Your membership or terminal permission for this store is disabled or restricted.',
    action: 'Ask the Store Owner to verify your active access in Settings → Staff Management.',
  },
  STORE_SETTINGS_CONFLICT: {
    title: 'Store Settings updated on another device',
    explanation: 'Another authorized Owner device saved newer Store Settings while this device had offline edits.',
    action: 'Open Settings to choose whether to keep the cloud profile or apply your local changes.',
  },
  UNMAPPED_PRODUCT_UNIT: {
    title: 'Product unit updated automatically',
    explanation: 'Some sale items had an unrecognized unit label. We\'ve updated them automatically—tap Sync Now to finish uploading.',
    action: 'Click Sync Now or Retry synchronization to finish uploading your queued sales.',
  },
  UNIT_MAPPING_CONFLICT: {
    title: 'Product unit updated automatically',
    explanation: 'Some sale items had an unrecognized unit label. We\'ve updated them automatically—tap Sync Now to finish uploading.',
    action: 'Click Sync Now or Retry synchronization to finish uploading your queued sales.',
  },
  NETWORK: {
    title: 'Waiting for internet connection',
    explanation: 'Waiting for internet connection. Your sales are safely saved on this device and will upload automatically when online.',
    action: 'Once connected, your pending updates will upload automatically, or tap Sync Now.',
  },
  NETWORK_ERROR: {
    title: 'Waiting for internet connection',
    explanation: 'Waiting for internet connection. Your sales are safely saved on this device and will upload automatically when online.',
    action: 'Once connected, your pending updates will upload automatically, or tap Sync Now.',
  },
  TIMEOUT: {
    title: 'Waiting for internet connection',
    explanation: 'Waiting for internet connection. Your sales are safely saved on this device and will upload automatically when online.',
    action: 'Once connected, your pending updates will upload automatically, or tap Sync Now.',
  },
  UNKNOWN_OUTCOME: {
    title: 'Waiting for server confirmation',
    explanation: 'The connection dropped before we received confirmation. Your sales are safely saved on this device and will retry automatically.',
    action: 'Tap Retry synchronization to verify and finish uploading.',
  },
  SYNC_RETRY: {
    title: 'Waiting to retry upload',
    explanation: 'Your sales are safely saved on this device and will upload automatically when the connection stabilizes.',
    action: 'Tap Retry synchronization to upload now.',
  },
  OUTBOX_RETRY_PENDING: {
    title: 'Sales waiting to finish uploading',
    explanation: 'Your sales are safely saved on this device and waiting for the next upload.',
    action: 'Tap Sync Now or Retry synchronization to upload now.',
  },
  SERVER_WAKING: {
    title: 'Server is waking up',
    explanation: 'Server is waking up — retrying automatically. Your sales remain safely saved on this device.',
    action: 'Wait a few seconds or tap Retry synchronization once connected.',
  },
  PRODUCT_NOT_MATCHED: {
    title: 'Item could not be matched to a store product',
    explanation: 'Item data could not be matched to a store product. Check Inventory or remove the stuck item under Technical Details.',
    action: 'Verify the product exists in Inventory, or open Technical Details to remove a corrupted item.',
  },
  PRODUCT_UNAVAILABLE: {
    title: 'Item could not be matched to a store product',
    explanation: 'Item data could not be matched to a store product. Check Inventory or remove the stuck item under Technical Details.',
    action: 'Verify the product exists in Inventory, or open Technical Details to remove a corrupted item.',
  },
  INVALID_PAYLOAD: {
    title: 'Sale details could not be matched',
    explanation: 'Item data could not be matched to a store product or valid total. Open Technical Details to review or remove this queued item.',
    action: 'Open Technical Details below to inspect or remove the stuck item.',
  },
  SYNC_FAILED: {
    title: 'Cloud server did not respond in time',
    explanation: 'Server is waking up — retrying automatically. Tap Sync Now in a few seconds if it is still queued.',
    action: 'Tap Retry synchronization to finish uploading.',
  },
}

export function describeSyncError(errorCode, phase = null, fallbackMessage = '') {
  if (!errorCode) return null
  const known = ERROR_GUIDES[errorCode]
  if (known) return { code: errorCode, phase, ...known }
  return {
    code: errorCode,
    phase,
    title: 'Could not complete cloud synchronization',
    explanation: fallbackMessage || 'Unable to finish syncing right now. Your sales are safely saved on this device—tap Sync Now to try again.',
    action: 'Verify your internet connection and click Retry synchronization.',
  }
}

export function formatSyncQueueStatus(status) {
  switch (status) {
    case 'SYNCED':
      return 'Synced'
    case 'READY_FOR_SYNC':
    case 'SYNCING':
      return 'Waiting to upload'
    case 'RETRY_PENDING':
      return 'Needs retry'
    case 'CONFLICT':
    case 'FAILED_REVIEW':
      return 'Needs review'
    default:
      return 'Waiting to upload'
  }
}

export function formatPhaseLabel(phase) {
  switch (phase) {
    case 'auth': return 'Authentication'
    case 'device': return 'Terminal verification'
    case 'upload': return 'Outbox upload'
    case 'download': return 'Cloud snapshot download'
    case 'validate': return 'Snapshot validation'
    case 'reconcile': return 'Local reconciliation'
    case 'settings': return 'Store settings sync'
    default: return 'Cloud check'
  }
}

export function deriveSyncStatusSummary({
  online = true,
  hosted = true,
  syncing = false,
  progressStep = '',
  pendingSales = 0,
  failedCount = 0,
  pendingSettings = false,
  settingsConflict = false,
  diagnostics = {},
} = {}) {
  const pendingTotal = (Number(pendingSales) || 0) + (pendingSettings ? 1 : 0)
  const errorCode = diagnostics?.lastErrorCode || null
  const errorPhase = diagnostics?.lastErrorPhase || null
  const lastSyncedAt = diagnostics?.lastSyncedAt || null
  const lastAttemptAt = diagnostics?.lastAttemptAt || null
  const phases = diagnostics?.phases || {}

  if (!hosted) {
    return {
      key: 'disabled',
      tone: 'neutral',
      headline: 'Cloud synchronization unavailable in this mode',
      subtitle: 'Business changes stay local to this browser profile.',
      pillText: 'Local mode',
      pendingTotal,
      errorCode: null,
      errorGuide: null,
      showRetry: false,
    }
  }

  if (syncing) {
    return {
      key: 'syncing',
      tone: 'info',
      headline: 'Synchronizing your store data...',
      subtitle: progressStep || 'Uploading changes and verifying cloud consistency...',
      pillText: 'Synchronizing',
      pendingTotal,
      errorCode,
      errorGuide: null,
      showRetry: false,
    }
  }

  if (!online) {
    return {
      key: 'offline',
      tone: 'warning',
      headline: 'Offline — Changes will sync when connected',
      subtitle: pendingTotal > 0
        ? `${pendingSales} queued sale(s)${pendingSettings ? ' and pending store settings' : ''} safely stored on this device.`
        : 'You can continue recording sales offline. Changes will sync automatically once reconnected.',
      pillText: pendingTotal > 0 ? `Offline · ${pendingTotal} pending` : 'Offline',
      pendingTotal,
      errorCode,
      errorGuide: null,
      showRetry: false,
    }
  }

  const isCloudPhaseError =
    pendingSales === 0 &&
    failedCount === 0 &&
    Boolean(errorCode) &&
    (
      ['download', 'validate', 'reconcile'].includes(errorPhase) ||
      [
        'SNAPSHOT_CONTENT_CONFLICT',
        'STALE_SNAPSHOT',
        'INVALID_SNAPSHOT',
        'INVALID_STOCK_SNAPSHOT',
        'INVALID_STOCK_VERSION',
        'SALE_EVIDENCE_CONFLICT',
        'DUPLICATE_SNAPSHOT_ID',
        'UNMAPPED_PRODUCT_UNIT',
        'STORE_SCOPE_MISMATCH',
        'UNKNOWN_OUTCOME',
      ].includes(errorCode)
    )

  if (isCloudPhaseError) {
    const errorGuide = describeSyncError(errorCode, errorPhase, diagnostics?.lastErrorMessage)
    return {
      key: 'cloud_refresh_failed',
      tone: 'error',
      headline: 'No local changes pending — Cloud refresh failed.',
      subtitle: errorGuide.explanation,
      pillText: 'Cloud refresh failed',
      pendingTotal,
      errorCode,
      errorPhase,
      errorGuide,
      lastSyncedAt,
      lastAttemptAt,
      showRetry: true,
    }
  }

  if (failedCount > 0 || Boolean(errorCode) || settingsConflict) {
    const effectiveCode = settingsConflict ? 'STORE_SETTINGS_CONFLICT' : (errorCode || 'OUTBOX_RETRY_PENDING')
    const errorGuide = describeSyncError(effectiveCode, settingsConflict ? 'settings' : errorPhase, diagnostics?.lastErrorMessage)
    return {
      key: 'error',
      tone: 'error',
      headline: 'Cloud synchronization needs attention',
      subtitle: errorGuide.explanation,
      pillText: 'Sync needs attention',
      pendingTotal,
      errorCode: effectiveCode,
      errorPhase: settingsConflict ? 'settings' : errorPhase,
      errorGuide,
      lastSyncedAt,
      lastAttemptAt,
      showRetry: true,
    }
  }

  if (pendingTotal > 0) {
    return {
      key: 'pending',
      tone: 'warning',
      headline: 'Changes waiting to synchronize',
      subtitle: `${pendingSales} pending sale(s)${pendingSettings ? ' and pending Store Settings' : ''} ready to upload to Supabase.`,
      pillText: `${pendingTotal} Pending`,
      pendingTotal,
      errorCode: null,
      errorGuide: null,
      lastSyncedAt,
      lastAttemptAt,
      showRetry: true,
    }
  }

  const verifiedUpToDate =
    Boolean(lastSyncedAt) &&
    phases.download === 'ok' &&
    phases.reconcile === 'ok' &&
    !errorCode

  if (verifiedUpToDate) {
    return {
      key: 'up_to_date',
      tone: 'success',
      headline: 'Up to date — No sync needed',
      subtitle: 'All store records, inventory balances, and settings match the latest confirmed cloud snapshot.',
      pillText: 'Up to date',
      pendingTotal: 0,
      errorCode: null,
      errorGuide: null,
      lastSyncedAt,
      lastAttemptAt,
      showRetry: false,
    }
  }

  return {
    key: 'checking',
    tone: 'info',
    headline: 'Ready to check cloud updates',
    subtitle: lastSyncedAt
      ? 'Run a cloud check to confirm the latest store snapshot on this device.'
      : 'Waiting for initial cloud snapshot verification.',
    pillText: 'Checking updates',
    pendingTotal: 0,
    errorCode: null,
    errorGuide: null,
    lastSyncedAt,
    lastAttemptAt,
    showRetry: false,
  }
}
