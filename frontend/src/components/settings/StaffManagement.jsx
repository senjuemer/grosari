import { useCallback, useEffect, useState } from 'react'
import { Camera, CheckCircle2, KeyRound, LoaderCircle, Pencil, ShieldOff, Trash2, UserPlus, UsersRound } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import {
  createMobileCashier,
  deleteCashier,
  disableCashier,
  enableCashier,
  listStaff,
  resetCashierPin,
  updateCashierAvatar,
  updateCashierInformation,
} from '../../services/staffManagement'
import { fileToDataUrl, getProfileInitials, resolveUserAvatarUrl, validateAvatarFile } from '../../services/avatarStorage'
import { formatPhMobileDisplay, isValidPhMobile, isValidPin } from '../../utils/phMobile'
import { formatFullName, normalizeNamePart } from '../../utils/name'

const fieldClass = 'mt-1.5 min-h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100'

export default function StaffManagement() {
  const { user } = useAuth()
  const [memberships, setMemberships] = useState([])
  const [avatarUrls, setAvatarUrls] = useState({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [cashierFirstName, setCashierFirstName] = useState('')
  const [cashierLastName, setCashierLastName] = useState('')
  const [cashierMobile, setCashierMobile] = useState('')
  const [cashierPin, setCashierPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [cashierAvatar, setCashierAvatar] = useState(null)
  const [avatarPreview, setAvatarPreview] = useState('')
  const [editingId, setEditingId] = useState(null)
  const [editFirstName, setEditFirstName] = useState('')
  const [editLastName, setEditLastName] = useState('')
  const [editMobile, setEditMobile] = useState('')
  const [resettingId, setResettingId] = useState(null)
  const [resetPin, setResetPin] = useState('')
  const [confirmResetPin, setConfirmResetPin] = useState('')

  const load = useCallback(async () => {
    try {
      const result = await listStaff({ user })
      setMemberships(result.memberships)
      const entries = await Promise.all(result.memberships.map(async (member) => {
        if (!member.avatar_path || !member.user_id) return [member.user_id, null]
        const url = await resolveUserAvatarUrl({
          storeId: user.storeId,
          userId: member.user_id,
          avatarPath: member.avatar_path,
        })
        return [member.user_id, url]
      }))
      setAvatarUrls(Object.fromEntries(entries.filter(([, url]) => url)))
      setError('')
    } catch (requestError) {
      setError(requestError.message || 'Could not load local staff accounts.')
    }
  }, [user])

  useEffect(() => {
    void load()
  }, [load])

  async function handleCreate(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!normalizeNamePart(cashierFirstName) || !normalizeNamePart(cashierLastName)) {
      return setError('Cashier first and last names are required.')
    }
    if (!isValidPhMobile(cashierMobile)) return setError('Enter a valid Philippine mobile number.')
    if (!isValidPin(cashierPin)) return setError('PIN must be exactly 6 numeric digits.')
    if (cashierPin !== confirmPin) return setError('PIN entries do not match.')

    setBusy(true)
    try {
      await createMobileCashier({
        user,
        firstName: cashierFirstName,
        lastName: cashierLastName,
        mobileNumber: cashierMobile,
        pin: cashierPin,
        confirmPin,
        avatarFile: cashierAvatar,
      })
      setCashierFirstName('')
      setCashierLastName('')
      setCashierMobile('')
      setCashierPin('')
      setConfirmPin('')
      setCashierAvatar(null)
      setAvatarPreview('')
      setNotice('Cashier account saved on this device. It will not be available on other devices.')
      await load()
    } catch (requestError) {
      setError(requestError.message || 'Could not create cashier account.')
    } finally {
      setBusy(false)
    }
  }

  async function handleAvatarSelect(employeeId, event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    setNotice('')
    try {
      validateAvatarFile(file)
      await updateCashierAvatar({ user, employeeId, file })
      setNotice('Cashier profile picture updated on this device.')
      await load()
    } catch (requestError) {
      setError(requestError.message || 'Could not update cashier profile picture.')
    }
  }

  async function handleAvatarRemove(employeeId) {
    setError('')
    setNotice('')
    try {
      await updateCashierAvatar({ user, employeeId, file: null })
      setNotice('Cashier profile picture removed.')
      await load()
    } catch (requestError) {
      setError(requestError.message || 'Could not remove cashier profile picture.')
    }
  }

  async function handleSaveInformation(employeeId) {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await updateCashierInformation({
        user,
        employeeId,
        firstName: editFirstName,
        lastName: editLastName,
        mobileNumber: editMobile,
      })
      setEditingId(null)
      setNotice('Cashier information updated on this device.')
      await load()
    } catch (requestError) {
      setError(requestError.message || 'Could not update cashier information.')
    } finally {
      setBusy(false)
    }
  }

  async function handleResetPin(employeeId) {
    setError('')
    setNotice('')
    if (!isValidPin(resetPin)) return setError('New PIN must be exactly 6 numeric digits.')
    if (resetPin !== confirmResetPin) return setError('PIN entries do not match.')
    setBusy(true)
    try {
      await resetCashierPin({ user, employeeId, newPin: resetPin, confirmPin: confirmResetPin })
      setResettingId(null)
      setResetPin('')
      setConfirmResetPin('')
      setNotice('Cashier PIN updated securely on this device.')
    } catch (requestError) {
      setError(requestError.message || 'Could not update cashier PIN.')
    } finally {
      setBusy(false)
    }
  }

  async function handleStatusChange(employee) {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const update = employee.status === 'active' ? disableCashier : enableCashier
      await update({ user, employeeId: employee.user_id })
      setNotice(employee.status === 'active' ? 'Cashier deactivated on this device.' : 'Cashier activated on this device.')
      await load()
    } catch (requestError) {
      setError(requestError.message || 'Could not update cashier status.')
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete(employee) {
    const confirmed = globalThis.confirm?.(`Delete ${formatFullName(employee) || 'this cashier'} from this device? Historical sales will remain.`)
    if (!confirmed) return
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await deleteCashier({ user, employeeId: employee.user_id })
      setNotice('Cashier account deleted from this device. Historical sales were preserved.')
      await load()
    } catch (requestError) {
      setError(requestError.message || 'Could not delete cashier account.')
    } finally {
      setBusy(false)
    }
  }

  async function chooseCreateAvatar(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      validateAvatarFile(file)
      const preview = await fileToDataUrl(file)
      if (!preview) throw new Error('Could not read the selected profile picture.')
      setCashierAvatar(file)
      setAvatarPreview(preview)
      setError('')
    } catch (requestError) {
      setError(requestError.message)
    }
  }

  return (
    <section className="space-y-5" aria-labelledby="staff-management-title">
      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-sari-50 text-sari-700"><UsersRound size={21} /></span>
        <div>
          <h2 id="staff-management-title" className="text-xl font-black text-slate-900">Staff</h2>
          <p className="mt-1 text-sm leading-6 text-slate-500">Manage cashier accounts saved in this browser’s local database. No staff data is synchronized to another device.</p>
        </div>
      </header>

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">{error}</p>}
      {notice && <p role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800"><CheckCircle2 size={16} />{notice}</p>}

      <form onSubmit={handleCreate} className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="mb-4 flex items-center gap-2"><UserPlus size={18} className="text-sari-700" /><h3 className="font-black text-slate-900">Add cashier</h3></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-bold text-slate-700">First Name<input required maxLength={60} value={cashierFirstName} onChange={(event) => setCashierFirstName(event.target.value)} className={fieldClass} autoComplete="given-name" /></label>
          <label className="text-xs font-bold text-slate-700">Last Name<input required maxLength={60} value={cashierLastName} onChange={(event) => setCashierLastName(event.target.value)} className={fieldClass} autoComplete="family-name" /></label>
          <label className="text-xs font-bold text-slate-700">Philippine mobile number<input required type="tel" inputMode="tel" value={cashierMobile} onChange={(event) => setCashierMobile(event.target.value)} placeholder="09XXXXXXXXX" className={fieldClass} autoComplete="tel" /></label>
          <label className="text-xs font-bold text-slate-700">Six-digit PIN<input required type="password" inputMode="numeric" maxLength={6} value={cashierPin} onChange={(event) => setCashierPin(event.target.value.replace(/\D/g, '').slice(0, 6))} className={`${fieldClass} font-mono tracking-widest`} autoComplete="new-password" /></label>
          <label className="text-xs font-bold text-slate-700">Confirm PIN<input required type="password" inputMode="numeric" maxLength={6} value={confirmPin} onChange={(event) => setConfirmPin(event.target.value.replace(/\D/g, '').slice(0, 6))} className={`${fieldClass} font-mono tracking-widest`} autoComplete="new-password" /></label>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {avatarPreview && <img src={avatarPreview} alt="Cashier profile preview" className="h-10 w-10 rounded-full object-cover" />}
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"><Camera size={15} />{cashierAvatar ? 'Change photo' : 'Add profile picture'}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={chooseCreateAvatar} className="sr-only" /></label>
            {cashierAvatar && <button type="button" onClick={() => { setCashierAvatar(null); setAvatarPreview('') }} className="text-xs font-semibold text-rose-700">Remove</button>}
          </div>
          <button type="submit" disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-sari-700 px-5 text-sm font-bold text-white hover:bg-sari-800 disabled:opacity-60">{busy ? <LoaderCircle size={16} className="animate-spin" /> : <UserPlus size={16} />}Add cashier</button>
        </div>
        <p className="mt-3 text-xs leading-5 text-slate-500">PINs are salted and hashed before storage. They are never shown after saving. Accounts and profile pictures remain local to this browser.</p>
      </form>

      <section aria-label="Staff list">
        <h3 className="mb-3 text-sm font-black text-slate-800">Cashiers ({memberships.length})</h3>
        {memberships.length ? <div className="space-y-3">{memberships.map((employee) => {
          const avatarUrl = avatarUrls[employee.user_id]
          const initials = getProfileInitials({ ...employee, mobileNumber: employee.mobile_number })
          return (
            <article key={employee.user_id} className="rounded-2xl border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  {avatarUrl ? <img src={avatarUrl} alt={`${formatFullName(employee)} profile`} className="h-11 w-11 shrink-0 rounded-full object-cover" /> : <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-sari-50 text-xs font-black text-sari-800">{initials}</span>}
                  <div className="min-w-0">
                    {editingId === employee.user_id ? <div className="grid gap-2 sm:grid-cols-2">
                      <label className="text-[11px] font-bold text-slate-600">First Name<input required maxLength={60} value={editFirstName} onChange={(event) => setEditFirstName(event.target.value)} className={fieldClass} autoComplete="given-name" /></label>
                      <label className="text-[11px] font-bold text-slate-600">Last Name<input required maxLength={60} value={editLastName} onChange={(event) => setEditLastName(event.target.value)} className={fieldClass} autoComplete="family-name" /></label>
                      <label className="text-[11px] font-bold text-slate-600">Mobile number<input type="tel" value={editMobile} onChange={(event) => setEditMobile(event.target.value)} className={fieldClass} /></label>
                      {!employee.first_name || !employee.last_name ? <p className="text-[11px] font-normal text-slate-500 sm:col-span-2">Existing name: {formatFullName(employee)}. Enter both fields to standardize it; the legacy name is not split automatically.</p> : null}
                    </div> : <><p className="truncate text-sm font-black text-slate-900">{formatFullName(employee) || 'Cashier'}</p><p className="text-xs text-slate-600">{formatPhMobileDisplay(employee.mobile_number)}</p></>}
                    <span className={`mt-1 inline-flex rounded-full px-2.5 py-1 text-[10px] font-bold ${employee.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{employee.status === 'active' ? 'Active' : 'Inactive'}</span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {editingId === employee.user_id ? <>
                    <button type="button" disabled={busy} onClick={() => void handleSaveInformation(employee.user_id)} className="rounded-lg bg-sari-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">Save</button>
                    <button type="button" onClick={() => setEditingId(null)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700">Cancel</button>
                  </> : <>
                    <button type="button" onClick={() => { setEditingId(employee.user_id); setEditFirstName(employee.first_name || ''); setEditLastName(employee.last_name || ''); setEditMobile(employee.mobile_number) }} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-bold text-slate-700"><Pencil size={14} />Edit</button>
                    <label className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-bold text-slate-700"><Camera size={14} />Photo<input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => void handleAvatarSelect(employee.user_id, event)} className="sr-only" /></label>
                    {avatarUrl && <button type="button" onClick={() => void handleAvatarRemove(employee.user_id)} className="min-h-10 rounded-lg border border-slate-200 px-3 text-xs font-bold text-slate-700">Remove photo</button>}
                  </>}
                </div>
              </div>

              {resettingId === employee.user_id && <div className="mt-4 grid gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-2">
                <label className="text-xs font-bold text-slate-700">New six-digit PIN<input type="password" inputMode="numeric" maxLength={6} value={resetPin} onChange={(event) => setResetPin(event.target.value.replace(/\D/g, '').slice(0, 6))} className={fieldClass} autoComplete="new-password" /></label>
                <label className="text-xs font-bold text-slate-700">Confirm new PIN<input type="password" inputMode="numeric" maxLength={6} value={confirmResetPin} onChange={(event) => setConfirmResetPin(event.target.value.replace(/\D/g, '').slice(0, 6))} className={fieldClass} autoComplete="new-password" /></label>
                <div className="flex flex-wrap gap-2 sm:col-span-2">
                  <button type="button" disabled={busy} onClick={() => void handleResetPin(employee.user_id)} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-sari-700 px-3 text-xs font-bold text-white disabled:opacity-50"><KeyRound size={14} />Save PIN</button>
                  <button type="button" onClick={() => { setResettingId(null); setResetPin(''); setConfirmResetPin('') }} className="min-h-10 rounded-lg border border-slate-200 px-3 text-xs font-bold text-slate-700">Cancel</button>
                </div>
              </div>}

              <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-slate-100 pt-3">
                {resettingId !== employee.user_id && <button type="button" onClick={() => { setResettingId(employee.user_id); setResetPin(''); setConfirmResetPin('') }} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-bold text-slate-700"><KeyRound size={14} />Reset PIN</button>}
                <button type="button" disabled={busy} onClick={() => void handleStatusChange(employee)} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-bold text-slate-700 disabled:opacity-50">{employee.status === 'active' ? <><ShieldOff size={14} />Deactivate</> : 'Activate'}</button>
                <button type="button" disabled={busy} onClick={() => void handleDelete(employee)} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-bold text-rose-700 disabled:opacity-50"><Trash2 size={14} />Delete</button>
              </div>
            </article>
          )
        })}</div> : <p className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-8 text-center text-sm text-slate-500">No cashiers are registered on this device.</p>}
      </section>
    </section>
  )
}
