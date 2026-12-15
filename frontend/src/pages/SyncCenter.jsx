import { useCallback, useEffect, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  CloudOff,
  Clock,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Wifi,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import PageHeader from '../components/common/PageHeader'
import { useAuth } from '../context/AuthContext'
import { addReconciliationNote, getReconciliationNotes, getScopedReconciliationEvents, removeScopedReconciliationEvent } from '../database/reconciliation'
import { clearSyncDiagnostics, getSyncDiagnostics, isHostedSyncEnabled, syncService } from '../services/sync'
import { deriveSyncStatusSummary, describeSyncError, formatSyncQueueStatus } from '../services/syncStatus'
import { formatPeso } from '../utils/currency'
import { useStoreProfile } from '../services/storeProfile'
import { createMysqlSyncClient, listMysqlSyncClients, revokeMysqlSyncClient } from '../services/mysqlSyncClients'
import { fetchBackendDualDbStatus } from '../services/expressSyncClient'
import {
  DEFAULT_SYNC_INTERVAL_MINUTES,
  SYNC_INTERVAL_PRESETS,
  fetchStoreSyncSchedule,
  formatSyncIntervalLabel,
  getStoreSyncSchedule,
  isLocalDesktopMysqlEnvironment,
  saveStoreSyncSchedule,
  toSyncIntervalMinutes,
  validateSyncIntervalMinutes,
} from '../services/syncSchedule'

function formatTimestamp(iso) {
  if (!iso) return 'Not yet recorded on this device'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'Not yet recorded on this device'
  return date.toLocaleString('en-PH', { timeZone: 'Asia/Manila' })
}

function PhasePill({ label, status }) {
  const styles =
    status === 'ok'
      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
      : status === 'failed' || status === 'conflict'
        ? 'border-rose-200 bg-rose-50 text-rose-700'
        : status === 'pending'
          ? 'border-amber-200 bg-amber-50 text-amber-800'
          : 'border-slate-200 bg-slate-50 text-slate-500'
  const text =
    status === 'ok'
      ? 'Verified'
      : status === 'failed'
        ? 'Failed'
        : status === 'conflict'
          ? 'Conflict'
          : status === 'pending'
            ? 'Pending'
            : 'Idle'

  return (
    <div className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs ${styles}`}>
      <span className="font-semibold">{label}</span>
      <span className="font-black uppercase tracking-wider text-[10px]">{text}</span>
    </div>
  )
}

export default function SyncCenter({ embedded = false }) {
  const { user } = useAuth()
  const storeProfile = useStoreProfile(user)
  const [queue, setQueue] = useState([])
  const [notes, setNotes] = useState({})
  const [noteDrafts, setNoteDrafts] = useState({})
  const [checkFeedback, setCheckFeedback] = useState(null)
  const [syncing, setSyncing] = useState(false)
  const [progressStep, setProgressStep] = useState('')
  const [showDiagnostics, setShowDiagnostics] = useState(false)
  const [expandedTechIds, setExpandedTechIds] = useState({})
  const [diagnostics, setDiagnostics] = useState(() =>
    user ? getSyncDiagnostics(user) : { lastSyncedAt: null, lastErrorCode: null, lastErrorMessage: null },
  )
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine))
  const [mirrorClients, setMirrorClients] = useState([])
  const [mirrorLabel, setMirrorLabel] = useState('Local MySQL Workbench Mirror')
  const [issuedToken, setIssuedToken] = useState(null)
  const [mirrorBusy, setMirrorBusy] = useState(false)
  const [mirrorError, setMirrorError] = useState('')
  const [dualDbStatus, setDualDbStatus] = useState(null)
  const initialSchedule = getStoreSyncSchedule(user?.storeId)
  const [scheduleEnabled, setScheduleEnabled] = useState(initialSchedule.enabled)
  const [intervalMinutes, setIntervalMinutes] = useState(initialSchedule.intervalMinutes)
  const [intervalInput, setIntervalInput] = useState(() => (
    initialSchedule.intervalMinutes >= 60 && initialSchedule.intervalMinutes % 60 === 0
      ? String(initialSchedule.intervalMinutes / 60)
      : String(initialSchedule.intervalMinutes)
  ))
  const [intervalUnit, setIntervalUnit] = useState(() => (
    initialSchedule.intervalMinutes >= 60 && initialSchedule.intervalMinutes % 60 === 0 ? 'hours' : 'minutes'
  ))
  const [scheduleBusy, setScheduleBusy] = useState(false)
  const [scheduleError, setScheduleError] = useState('')
  const [scheduleNotice, setScheduleNotice] = useState('')
  const userId = user?.id
  const storeId = user?.storeId
  const storeRole = user?.storeRole
  const transportEnabled = isHostedSyncEnabled()
  const showLocalMysqlMirror = storeRole === 'owner' && transportEnabled && isLocalDesktopMysqlEnvironment(dualDbStatus)

  const load = useCallback(async () => {
    if (!storeId || !userId) return
    const actor = { id: userId, storeId, storeRole }
    const events = await getScopedReconciliationEvents(actor)
    setQueue(events)
    setDiagnostics(getSyncDiagnostics(actor))
    const loadedNotes = {}
    for (const event of events) {
      loadedNotes[event.operationId] = await getReconciliationNotes({ user: actor, eventId: event.operationId })
    }
    setNotes(loadedNotes)
    if (storeRole === 'owner' && transportEnabled) {
      try {
        const [dbStat, remoteSchedule] = await Promise.all([
          fetchBackendDualDbStatus().catch(() => null),
          fetchStoreSyncSchedule({ storeId }).catch(() => null),
        ])
        setDualDbStatus(dbStat)
        if (remoteSchedule) {
          setScheduleEnabled(remoteSchedule.enabled !== false)
          const mins = Number(remoteSchedule.intervalMinutes || DEFAULT_SYNC_INTERVAL_MINUTES)
          setIntervalMinutes(mins)
          if (mins >= 60 && mins % 60 === 0) {
            setIntervalUnit('hours')
            setIntervalInput(String(mins / 60))
          } else {
            setIntervalUnit('minutes')
            setIntervalInput(String(mins))
          }
        }
        if (isLocalDesktopMysqlEnvironment(dbStat)) {
          const list = await listMysqlSyncClients({ storeId })
          setMirrorClients(list)
          setMirrorError('')
        } else {
          setMirrorClients([])
        }
      } catch {
        setMirrorClients([])
      }
    }
  }, [userId, storeId, storeRole, transportEnabled])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const onNet = () => setOnline(typeof navigator === 'undefined' ? true : navigator.onLine)
    const onProgress = (event) => {
      if (event?.detail?.step) setProgressStep(event.detail.step)
    }
    const onSyncDone = () => { void load() }
    window.addEventListener('online', onNet)
    window.addEventListener('offline', onNet)
    window.addEventListener('grosari:sync-progress', onProgress)
    window.addEventListener('grosari:sync-completed', onSyncDone)
    window.addEventListener('grosari:store-profile-updated', onSyncDone)
    return () => {
      window.removeEventListener('online', onNet)
      window.removeEventListener('offline', onNet)
      window.removeEventListener('grosari:sync-progress', onProgress)
      window.removeEventListener('grosari:sync-completed', onSyncDone)
      window.removeEventListener('grosari:store-profile-updated', onSyncDone)
    }
  }, [load])

  const triggerSync = async () => {
    if (syncing || !transportEnabled) return
    setSyncing(true)
    setProgressStep('Starting synchronization…')
    setCheckFeedback(null)
    try {
      const result = await syncService.sync(user, { manual: true })
      await load()
      if (result?.state === 'synced') {
        if (result.noChanges) {
          setCheckFeedback({
            tone: 'success',
            text: 'No sync needed. Your store data is already up to date.',
          })
        } else {
          setCheckFeedback({
            tone: 'success',
            text: 'Your store data is up to date.',
          })
        }
      }
    } finally {
      setSyncing(false)
      setProgressStep('')
    }
  }

  const saveNote = async (eventId) => {
    try {
      await addReconciliationNote({ user, eventId, note: noteDrafts[eventId] || '' })
      setNoteDrafts((current) => ({ ...current, [eventId]: '' }))
      await load()
      setCheckFeedback({ tone: 'neutral', text: 'Review note saved locally; the original sale record was not modified.' })
    } catch (error) {
      setCheckFeedback({ tone: 'error', text: error.message })
    }
  }

  const handleRemoveStuckItem = async (eventId) => {
    if (!eventId || typeof removeScopedReconciliationEvent !== 'function') return
    const confirmed = typeof window?.confirm === 'function'
      ? window.confirm('Remove this stuck item from the sync queue? Only remove items that cannot finish uploading.')
      : true
    if (!confirmed) return
    try {
      await removeScopedReconciliationEvent({ user, eventId })
      const remainingEvents = await getScopedReconciliationEvents({ id: userId, storeId, storeRole })
      if (!remainingEvents.some((item) => item.status !== 'SYNCED')) {
        clearSyncDiagnostics?.({ id: userId, storeId, storeRole })
      }
      await load()
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('grosari:sync-completed'))
      }
      setCheckFeedback({ tone: 'neutral', text: 'Stuck item removed from the synchronization queue.' })
    } catch (error) {
      setCheckFeedback({ tone: 'error', text: error.message || 'Could not remove stuck item.' })
    }
  }

  const handleIssueMirrorClient = async () => {
    if (mirrorBusy || !storeId) return
    setMirrorBusy(true)
    setMirrorError('')
    try {
      const created = await createMysqlSyncClient({ storeId, label: mirrorLabel })
      setIssuedToken(created)
      await load()
    } catch (error) {
      setMirrorError(error.message)
    } finally {
      setMirrorBusy(false)
    }
  }

  const handleRevokeMirrorClient = async (clientId) => {
    if (mirrorBusy || !storeId) return
    setMirrorBusy(true)
    setMirrorError('')
    try {
      await revokeMysqlSyncClient({ storeId, clientId })
      await load()
    } catch (error) {
      setMirrorError(error.message)
    } finally {
      setMirrorBusy(false)
    }
  }

  const handleSaveSchedule = async (event) => {
    event?.preventDefault?.()
    if (!storeId || scheduleBusy) return
    setScheduleError('')
    setScheduleNotice('')
    let validatedMinutes
    try {
      const converted = toSyncIntervalMinutes(intervalInput, intervalUnit)
      validatedMinutes = validateSyncIntervalMinutes(converted)
    } catch (err) {
      setScheduleError(err.message || 'Sync interval must be between 10 minutes and 24 hours.')
      return
    }
    setScheduleBusy(true)
    try {
      const saved = await saveStoreSyncSchedule({
        storeId,
        enabled: scheduleEnabled,
        intervalMinutes: validatedMinutes,
      })
      setIntervalMinutes(saved.intervalMinutes)
      setScheduleEnabled(saved.enabled)
      setScheduleNotice(
        saved.enabled
          ? `Scheduled auto-sync saved: ${formatSyncIntervalLabel(saved.intervalMinutes)}.`
          : 'Scheduled background auto-sync paused. Manual Sync Now remains available.',
      )
    } catch (err) {
      setScheduleError(err.message || 'Could not update sync schedule.')
    } finally {
      setScheduleBusy(false)
    }
  }

  const applyIntervalPreset = (presetMinutes) => {
    setScheduleError('')
    setScheduleNotice('')
    setIntervalMinutes(presetMinutes)
    if (presetMinutes >= 60 && presetMinutes % 60 === 0) {
      setIntervalUnit('hours')
      setIntervalInput(String(presetMinutes / 60))
    } else {
      setIntervalUnit('minutes')
      setIntervalInput(String(presetMinutes))
    }
  }

  const handleToggleScheduleEnabled = async () => {
    const nextEnabled = !scheduleEnabled
    setScheduleEnabled(nextEnabled)
    if (!storeId) return
    setScheduleError('')
    setScheduleNotice('')
    try {
      const currentValid = validateSyncIntervalMinutes(
        toSyncIntervalMinutes(intervalInput, intervalUnit) || intervalMinutes,
      )
      await saveStoreSyncSchedule({
        storeId,
        enabled: nextEnabled,
        intervalMinutes: currentValid,
      })
      setScheduleNotice(
        nextEnabled
          ? `Scheduled auto-sync enabled (${formatSyncIntervalLabel(currentValid)}).`
          : 'Scheduled background auto-sync paused.',
      )
    } catch {
      /* will be validated on Save */
    }
  }

  const pendingSales = queue.filter((item) => item.status !== 'SYNCED').length
  const failedOps = queue.filter((item) => ['FAILED_REVIEW', 'CONFLICT', 'RETRY_PENDING'].includes(item.status)).length
  const pendingSettings = Boolean(storeProfile?.pendingSync)
  const settingsConflict = Boolean(storeProfile?.conflictCloud)

  const summary = deriveSyncStatusSummary({
    online,
    hosted: transportEnabled,
    syncing,
    progressStep,
    pendingSales,
    failedCount: failedOps,
    pendingSettings,
    settingsConflict,
    diagnostics,
  })

  const toneConfig = {
    success: {
      Icon: CheckCircle2,
      card: 'border-emerald-200 bg-emerald-50/50',
      badge: 'bg-emerald-100 text-emerald-800',
      iconWrap: 'bg-emerald-100 text-emerald-700',
      title: 'text-emerald-950',
      sub: 'text-emerald-800',
    },
    info: {
      Icon: LoaderCircle,
      card: 'border-blue-200 bg-blue-50/50',
      badge: 'bg-blue-100 text-blue-800',
      iconWrap: 'bg-blue-100 text-blue-700',
      title: 'text-blue-950',
      sub: 'text-blue-800',
      spin: summary.key === 'syncing',
    },
    warning: {
      Icon: CloudOff,
      card: 'border-amber-200 bg-amber-50/60',
      badge: 'bg-amber-100 text-amber-800',
      iconWrap: 'bg-amber-100 text-amber-700',
      title: 'text-amber-950',
      sub: 'text-amber-800',
    },
    error: {
      Icon: AlertCircle,
      card: 'border-rose-200 bg-rose-50/60',
      badge: 'bg-rose-100 text-rose-800',
      iconWrap: 'bg-rose-100 text-rose-700',
      title: 'text-rose-950',
      sub: 'text-rose-800',
    },
    neutral: {
      Icon: CloudOff,
      card: 'border-slate-200 bg-slate-50',
      badge: 'bg-slate-200 text-slate-700',
      iconWrap: 'bg-slate-200 text-slate-700',
      title: 'text-slate-900',
      sub: 'text-slate-600',
    },
  }[summary.tone || 'neutral']

  const StatusIcon = toneConfig.Icon
  const primaryButtonLabel = !transportEnabled
    ? 'Sync disabled'
    : syncing
      ? (/connecting to cloud server/i.test(progressStep) ? 'Connecting to cloud server…' : 'Synchronizing…')
      : summary.key === 'error' || summary.key === 'cloud_refresh_failed'
        ? 'Retry synchronization'
        : summary.key === 'up_to_date'
          ? 'Check updates'
          : 'Sync Now'
  const Container = embedded ? 'section' : 'main'

  return (
    <Container className={`${embedded ? 'space-y-5' : 'mx-auto max-w-[1000px] p-4 pb-24 lg:p-8'}`}>
      <PageHeader
        title="Sync Center"
            description={transportEnabled ? 'Review synchronization status and local reconciliation details.' : 'Review local records and reconciliation details. Cloud synchronization is disabled.'}
        action={
          <button
            type="button"
            disabled={!transportEnabled || syncing}
            onClick={() => void triggerSync()}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold text-white shadow-sm transition disabled:cursor-not-allowed disabled:opacity-60 ${
              summary.key === 'error' || summary.key === 'cloud_refresh_failed'
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-sari-700 hover:bg-sari-800'
            }`}
          >
            <RefreshCw size={17} className={syncing ? 'animate-spin' : ''} />
            <span>{primaryButtonLabel}</span>
          </button>
        }
      />

      {!transportEnabled && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-900">Local-only mode is active. No cloud requests are made, and data in this browser is not synchronized with your phone or other devices.</p>}

      {checkFeedback && (
        <p
          role="status"
          className={`mb-4 rounded-xl px-4 py-3 text-sm font-semibold ${
            checkFeedback.tone === 'success'
              ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
              : checkFeedback.tone === 'error'
                ? 'border border-rose-200 bg-rose-50 text-rose-800'
                : 'border border-slate-200 bg-slate-50 text-slate-700'
          }`}
        >
          {checkFeedback.text}
        </p>
      )}

      {/* Main Status Card */}
      <section className={`rounded-2xl border p-5 shadow-sm ${toneConfig.card}`}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3.5">
            <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${toneConfig.iconWrap}`}>
              <StatusIcon size={22} className={toneConfig.spin ? 'animate-spin' : ''} />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className={`text-lg font-black ${toneConfig.title}`}>{summary.headline}</h2>
              </div>
              <p className={`mt-1 text-sm ${toneConfig.sub}`}>{summary.subtitle}</p>
              {summary.errorGuide?.action && (
                <p className="mt-2 text-xs font-semibold text-rose-900/90">{summary.errorGuide.action}</p>
              )}
              {settingsConflict && (
                <Link
                  to="/settings"
                  className="mt-2 inline-flex items-center rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-rose-700 shadow-sm hover:bg-rose-50"
                >
                  Resolve settings conflict in Settings →
                </Link>
              )}
            </div>
          </div>
        </div>

        {/* Status Indicators Grid */}
        <div className="mt-5 grid gap-3 border-t border-black/5 pt-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl bg-white/90 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              <Wifi size={13} /> Cloud connection
            </div>
            <p className="mt-1 text-sm font-black text-slate-900">
              {!transportEnabled ? 'Disabled' : online ? 'Connected' : 'Offline'}
            </p>
          </div>
          <div className="rounded-xl bg-white/90 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              <Clock size={13} /> Last successful sync
            </div>
            <p className="mt-1 text-xs font-bold text-slate-800">{formatTimestamp(diagnostics?.lastSyncedAt)}</p>
          </div>
          <div className="rounded-xl bg-white/90 p-3">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Pending changes</p>
            <p className="mt-1 text-sm font-black text-slate-900">
              {pendingSales} sale{pendingSales === 1 ? '' : 's'}
              {pendingSettings ? ' + settings' : ''}
            </p>
          </div>
          <div className="rounded-xl bg-white/90 p-3">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              <ShieldCheck size={13} /> Failed / conflicts
            </div>
            <p className={`mt-1 text-sm font-black ${failedOps > 0 || settingsConflict ? 'text-rose-700' : 'text-slate-900'}`}>
              {failedOps + (settingsConflict ? 1 : 0)}
            </p>
          </div>
        </div>

        {/* Technical Diagnostics Toggle */}
        <div className="mt-4 border-t border-black/5 pt-3">
          <button
            type="button"
            onClick={() => setShowDiagnostics((open) => !open)}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-slate-900"
          >
            <ChevronDown size={15} className={`transition ${showDiagnostics ? 'rotate-180' : ''}`} />
            <span>{showDiagnostics ? 'Hide technical details' : 'Technical Details'}</span>
          </button>

          {showDiagnostics && (
            <div className="mt-3 space-y-3 rounded-xl bg-white/95 p-4 text-xs">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <PhasePill label="Upload queue" status={diagnostics?.phases?.upload || (pendingSales > 0 ? 'pending' : 'idle')} />
                <PhasePill label="Cloud snapshot" status={diagnostics?.phases?.download || 'idle'} />
                <PhasePill label="Reconciliation" status={diagnostics?.phases?.reconcile || 'idle'} />
                <PhasePill label="Store settings" status={pendingSettings ? 'pending' : settingsConflict ? 'conflict' : (diagnostics?.phases?.settings || 'idle')} />
              </div>
              <div className="grid gap-2 text-slate-600 sm:grid-cols-3">
                <p><strong className="text-slate-800">Last attempt:</strong> {formatTimestamp(diagnostics?.lastAttemptAt)}</p>
                <p><strong className="text-slate-800">Diagnostic code:</strong> {summary.errorCode || 'None'}</p>
                <p><strong className="text-slate-800">Store ID:</strong> {user?.storeId?.slice(0, 8) || '—'}…</p>
              </div>
              {showLocalMysqlMirror && dualDbStatus && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                  <strong className="text-slate-800">Dual-DB Mirror:</strong>{' '}
                  Supabase {dualDbStatus.supabaseAvailable ? 'Connected' : 'Unavailable'} · Local MySQL {dualDbStatus.mysqlAvailable ? 'Connected' : 'Standby'}
                  {dualDbStatus.lastSyncedAt ? ` · Last dual sync ${formatTimestamp(dualDbStatus.lastSyncedAt)}` : ''}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {storeRole === 'owner' && transportEnabled && (
        <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5" aria-labelledby="sync-schedule-heading">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 id="sync-schedule-heading" className="text-sm font-black uppercase tracking-wider text-slate-700">
                Scheduled Auto-Sync
              </h3>
              <p className="mt-1 text-xs text-slate-500">
                Configure how often background sync runs across devices (between 10 minutes and 24 hours). Active: <strong className="text-slate-800">{scheduleEnabled ? formatSyncIntervalLabel(intervalMinutes) : 'Paused'}</strong>.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={scheduleEnabled}
              onClick={() => void handleToggleScheduleEnabled()}
              className={`inline-flex min-h-10 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                scheduleEnabled
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-slate-200 bg-slate-100 text-slate-600'
              }`}
            >
              <span>{scheduleEnabled ? 'Auto-sync enabled' : 'Auto-sync paused'}</span>
            </button>
          </div>

          <div className="mt-4 flex flex-wrap gap-1.5">
            {SYNC_INTERVAL_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyIntervalPreset(preset.minutes)}
                aria-pressed={intervalMinutes === preset.minutes}
                className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                  intervalMinutes === preset.minutes
                    ? 'border-sari-600 bg-sari-700 text-white'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <form noValidate onSubmit={handleSaveSchedule} className="mt-4 flex flex-wrap items-end gap-2.5">
            <label className="text-xs font-bold text-slate-700">
              Custom interval
              <input
                type="number"
                min={intervalUnit === 'hours' ? 1 : 10}
                max={intervalUnit === 'hours' ? 24 : 1440}
                step={1}
                aria-label="Sync interval value"
                value={intervalInput}
                onChange={(e) => setIntervalInput(e.target.value)}
                className="mt-1 block min-h-11 w-28 rounded-xl border border-slate-200 bg-white px-3 text-base font-normal tabular-nums text-slate-900 outline-none focus:border-sari-600 sm:text-sm"
              />
            </label>
            <label className="text-xs font-bold text-slate-700">
              Unit
              <select
                aria-label="Sync interval unit"
                value={intervalUnit}
                onChange={(e) => setIntervalUnit(e.target.value)}
                className="mt-1 block min-h-11 rounded-xl border border-slate-200 bg-white px-3 text-base font-normal text-slate-900 outline-none focus:border-sari-600 sm:text-sm"
              >
                <option value="minutes">Minutes</option>
                <option value="hours">Hours</option>
              </select>
            </label>
            <button
              type="submit"
              disabled={scheduleBusy}
              className="min-h-11 rounded-xl bg-sari-700 px-4 text-xs font-bold text-white hover:bg-sari-800 disabled:opacity-50"
            >
              {scheduleBusy ? 'Saving…' : 'Save Schedule'}
            </button>
          </form>

          {scheduleError && <p role="alert" className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{scheduleError}</p>}
          {scheduleNotice && <p role="status" className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">{scheduleNotice}</p>}
        </section>
      )}

      {showLocalMysqlMirror && (
        <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-black uppercase tracking-wider text-slate-700">Local MySQL Mirror Sync</h3>
              <p className="mt-1 text-xs text-slate-500">
                Express-managed sync bridge for local MySQL Workbench (grosari_local). Online checkout works normally even when the local MySQL worker is offline.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                value={mirrorLabel}
                onChange={(e) => setMirrorLabel(e.target.value)}
                maxLength={120}
                placeholder="Worker label"
                className="min-h-11 rounded-xl border border-slate-200 px-3 py-2 text-base text-slate-700 sm:text-xs"
              />
              <button
                type="button"
                disabled={mirrorBusy || !online}
                onClick={handleIssueMirrorClient}
                className="rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {mirrorBusy ? 'Working…' : 'Issue sync client'}
              </button>
            </div>
          </div>

          {mirrorError && <p className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">{mirrorError}</p>}

          {issuedToken?.token && (
            <div className="mt-3 space-y-1.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
              <p className="font-bold">Save this scoped sync token now (shown once):</p>
              <p className="break-all font-mono text-[11px]">{issuedToken.token}</p>
              {issuedToken?.config && (
                <p className="text-[11px] text-amber-900">
                  MySQL Bridge: {issuedToken.config.host}:{issuedToken.config.port}/{issuedToken.config.database} · Desktop API: {issuedToken.config.viteApiBaseUrl}
                </p>
              )}
            </div>
          )}

          <div className="mt-4 space-y-2">
            {mirrorClients.map((clientRow) => {
              const isRevoked = Boolean(clientRow.revoked_at)
              const lastSeenMs = clientRow.last_seen_at ? Date.parse(clientRow.last_seen_at) : 0
              const stale = !lastSeenMs || Date.now() - lastSeenMs > 5 * 60 * 1000
              return (
                <div key={clientRow.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50 px-3.5 py-2.5 text-xs">
                  <div>
                    <p className="font-bold text-slate-800">{clientRow.label}</p>
                    <p className="text-slate-500">
                      Checkpoint seq #{clientRow.last_checkpoint_seq ?? 0} · Last seen: {clientRow.last_seen_at ? formatTimestamp(clientRow.last_seen_at) : 'Never polled'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${isRevoked ? 'bg-rose-100 text-rose-700' : stale ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700'}`}>
                      {isRevoked ? 'Revoked' : stale ? 'Offline / Awaiting poll' : 'Worker polling'}
                    </span>
                    {!isRevoked && (
                      <button
                        type="button"
                        disabled={mirrorBusy}
                        onClick={() => handleRevokeMirrorClient(clientRow.id)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 hover:bg-rose-50 hover:text-rose-700"
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
            {mirrorClients.length === 0 && (
              <p className="rounded-xl border border-dashed border-slate-200 py-4 text-center text-xs text-slate-500">
                No local MySQL mirror clients registered for this store yet.
              </p>
            )}
          </div>
        </section>
      )}

      {/* Queue & Reconciliation Items (shown only when present or when non-empty) */}
      <section className="mt-6">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-black uppercase tracking-wider text-slate-500">
            Synchronization queue ({queue.length})
          </h3>
        </div>
        <div className="space-y-3">
          {queue.map((item) => {
            const techOpen = Boolean(expandedTechIds[item.operationId])
            const itemCount = Array.isArray(item.payload?.items) ? item.payload.items.length : 0
            const totalText = Number.isFinite(Number(item.payload?.totalCentavos))
              ? formatPeso(item.payload.totalCentavos)
              : null
            const itemGuide = item.lastErrorCode ? describeSyncError(item.lastErrorCode) : null
            const statusLabel = formatSyncQueueStatus(item.status)
            return (
              <article key={item.operationId} className="rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      {item.saleId ? `POS Sale · ${formatTimestamp(item.createdAt)}` : `Store Update · ${formatTimestamp(item.createdAt)}`}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      {[
                        itemCount > 0 ? `${itemCount} item${itemCount === 1 ? '' : 's'}` : null,
                        totalText,
                        !itemCount && !totalText ? 'Saved safely on this device' : null,
                      ].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <span className={`rounded-full px-3 py-1 text-xs font-bold ${item.status === 'SYNCED' ? 'bg-emerald-50 text-emerald-700' : ['CONFLICT', 'FAILED_REVIEW'].includes(item.status) ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-800'}`}>
                    {statusLabel}
                  </span>
                </div>
                {itemGuide && (
                  <p className="mt-2 rounded-xl bg-rose-50/70 px-3 py-2 text-xs font-medium text-rose-800">
                    {itemGuide.explanation}
                  </p>
                )}
                <div className="mt-2">
                  <button
                    type="button"
                    onClick={() => setExpandedTechIds((prev) => ({ ...prev, [item.operationId]: !prev[item.operationId] }))}
                    className="text-[11px] font-semibold text-slate-500 hover:text-slate-800"
                  >
                    {techOpen ? 'Hide Technical Details' : 'Technical Details'}
                  </button>
                  {techOpen && (
                    <div className="mt-2 space-y-2 rounded-xl border border-slate-100 bg-slate-50 p-3 text-[11px] text-slate-600">
                      <div className="space-y-1">
                        <p>Operation ID: {item.operationId || 'unidentified'}</p>
                        <p>Sale ID: {item.saleId || 'unidentified'}</p>
                        <p>Attempts: {item.attempts ?? 0} · Error class: {item.lastErrorClass || 'none'} · Review required: {item.manualReviewRequired ? 'yes' : 'no'}</p>
                        {item.lastErrorCode && <p>Code: {item.lastErrorCode}</p>}
                      </div>
                      {item.status !== 'SYNCED' && (
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={() => void handleRemoveStuckItem(item.operationId)}
                            className="rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-rose-700 hover:bg-rose-50"
                          >
                            Remove Stuck Item
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
                {item.manualReviewRequired && (
                  <>
                    <div className="mt-3 space-y-2">
                      {(notes[item.operationId] || []).map((note) => (
                        <p key={note.id} className="rounded-lg bg-slate-50 p-2 text-xs text-slate-600">
                          {note.note} · {formatTimestamp(note.createdAt)}
                        </p>
                      ))}
                    </div>
                    <div className="mt-3 flex gap-2">
                      <input
                        value={noteDrafts[item.operationId] || ''}
                        onChange={(event) => setNoteDrafts((current) => ({ ...current, [item.operationId]: event.target.value }))}
                        maxLength={1000}
                        placeholder="Add a local review note"
                        className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      />
                      <button onClick={() => void saveNote(item.operationId)} className="rounded-lg bg-slate-700 px-3 py-2 text-xs font-bold text-white">
                        Save note
                      </button>
                    </div>
                  </>
                )}
              </article>
            )
          })}
          {!queue.length && (
            <p className="rounded-2xl border border-dashed border-slate-300 bg-white py-12 text-center text-sm text-slate-500">
              No local sales waiting in the synchronization queue.
            </p>
          )}
        </div>
      </section>
    </Container>
  )
}
