import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CircleUserRound, Cloud, LoaderCircle, Save, Store, UsersRound } from 'lucide-react'
import PageHeader from '../components/common/PageHeader'
import MyProfileSettings from '../components/settings/MyProfileSettings'
import StaffManagement from '../components/settings/StaffManagement'
import SyncCenter from './SyncCenter'
import { useAuth } from '../context/AuthContext'
import { updateLocalOwnerProfile } from '../services/mobilePinAuth'
import { extractProfileFields, saveStoreProfile, useStoreProfile } from '../services/storeProfile'
import { getPrinterPaperWidthSetting, savePrinterPaperWidthSetting } from '../utils/storeSettings'
import { buildFullName, formatFullName } from '../utils/name'
import { getPhMobileMaxLength, sanitizePhMobileInput, validatePhMobileInput } from '../utils/phMobile'
import { isOwnerUser } from '../utils/userRole'

const sections = [
  { id: 'profile', label: 'Profile', icon: CircleUserRound },
  { id: 'store', label: 'Store', icon: Store },
  { id: 'staff', label: 'Staff', icon: UsersRound },
  { id: 'sync-center', label: 'Sync Center', icon: Cloud },
]

const fieldClass = 'mt-2 min-h-12 w-full rounded-xl border border-slate-200 px-4 text-base font-normal outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm'

function createStoreForm(profile, user) {
  return {
    ...extractProfileFields(profile),
    ownerFirstName: user?.firstName || '',
    ownerLastName: user?.lastName || '',
  }
}

function StoreSettings({ user, updateOfflineUserProfile }) {
  const profile = useStoreProfile(user)
  const [form, setForm] = useState(() => createStoreForm(profile, user))
  const [paperWidth, setPaperWidth] = useState(() => getPrinterPaperWidthSetting(user))
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [contactError, setContactError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!dirty) setForm(createStoreForm(profile, user))
  }, [dirty, profile, user])

  function updateField(key, value) {
    setDirty(true)
    setNotice('')
    setError('')
    setForm((current) => ({ ...current, [key]: value }))
  }

  function updateContactField(rawValue) {
    const sanitized = sanitizePhMobileInput(rawValue)
    setDirty(true)
    setNotice('')
    setError('')
    setContactError(sanitized.error || '')
    setForm((current) => ({ ...current, contact: sanitized.value }))
  }

  function cancelChanges() {
    setForm(createStoreForm(profile, user))
    setPaperWidth(getPrinterPaperWidthSetting(user))
    setDirty(false)
    setError('')
    setContactError('')
    setNotice('')
  }

  async function save(event) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      if (Boolean(form.ownerFirstName.trim()) !== Boolean(form.ownerLastName.trim())) {
        setError('Enter both the owner first name and last name, or leave both unchanged.')
        return
      }
      const ownerName = form.ownerFirstName.trim() && form.ownerLastName.trim()
        ? buildFullName(form.ownerFirstName, form.ownerLastName)
        : form.owner
      if (form.ownerFirstName.trim() && form.ownerLastName.trim() && ownerName.length > 120) {
        setError('The owner’s first and last names must be 120 characters or fewer combined.')
        return
      }
      const contactCheck = validatePhMobileInput(form.contact, { required: false })
      if (!contactCheck.valid) {
        setContactError(contactCheck.error)
        setError(contactCheck.error)
        return
      }
      setContactError('')
      const result = await saveStoreProfile({ user, values: { ...form, contact: contactCheck.value || '', owner: ownerName } })
      if (result.status === 'error' || result.status === 'conflict') {
        setError(result.message || 'Could not save store information.')
        return
      }
      let updatedUser = user
      if (form.ownerFirstName.trim() && form.ownerLastName.trim() && user?.offlineAuthenticated) {
        try {
          updatedUser = await updateLocalOwnerProfile({
            user,
            firstName: form.ownerFirstName,
            lastName: form.ownerLastName,
            username: user.username,
          })
          updateOfflineUserProfile(updatedUser)
        } catch (profileError) {
          setDirty(false)
          setError(`Store information was saved, but the personal name could not be updated: ${profileError.message}`)
          return
        }
      }
      savePrinterPaperWidthSetting(user, paperWidth)
      setDirty(false)
      setForm(createStoreForm(result.profile || { ...form, owner: ownerName }, updatedUser))
      setNotice(result.status === 'local'
        ? 'Store information saved on this device. It is not shared with other devices.'
        : result.message || 'Store information saved.')
    } catch (saveError) {
      setError(saveError.message || 'Could not save store information.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-5">
      <header>
        <h2 className="text-xl font-black text-slate-900">Store</h2>
        <p className="mt-1 text-sm leading-6 text-slate-500">Edit store details and the terminal receipt layout.</p>
      </header>

      <form onSubmit={save} className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
        <h3 className="font-black text-slate-900">Store information</h3>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-bold text-slate-700 sm:col-span-2">Store name<input required maxLength={160} value={form.storeName} onChange={(event) => updateField('storeName', event.target.value)} className={fieldClass} /></label>
          <label className="text-sm font-bold text-slate-700">Owner first name<input maxLength={60} value={form.ownerFirstName} onChange={(event) => updateField('ownerFirstName', event.target.value)} className={fieldClass} autoComplete="given-name" /></label>
          <label className="text-sm font-bold text-slate-700">Owner last name<input maxLength={60} value={form.ownerLastName} onChange={(event) => updateField('ownerLastName', event.target.value)} className={fieldClass} autoComplete="family-name" /></label>
          {(!form.ownerFirstName || !form.ownerLastName) && form.owner && (
            <p className="text-xs leading-5 text-slate-500 sm:col-span-2">
              Existing owner name: <strong>{formatFullName(form.owner)}</strong>. It will remain unchanged unless both fields are entered; the legacy name is not split automatically.
            </p>
          )}
          <label className="text-sm font-bold text-slate-700 sm:col-span-2">Store address<textarea maxLength={500} rows={3} value={form.address} onChange={(event) => updateField('address', event.target.value)} className={`${fieldClass} py-3`} /></label>
          <label className="text-sm font-bold text-slate-700">
            Contact number
            <input
              type="tel"
              inputMode="numeric"
              maxLength={getPhMobileMaxLength(form.contact)}
              value={form.contact}
              onChange={(event) => updateContactField(event.target.value)}
              placeholder="09171234567 or 639171234567"
              className={`${fieldClass} ${contactError ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-100' : ''}`}
            />
            {contactError && <span role="alert" className="mt-1 block text-xs font-semibold text-rose-600">{contactError}</span>}
          </label>
        </div>

        <div className="mt-6 border-t border-slate-100 pt-5">
          <h3 className="font-black text-slate-900">Receipt settings</h3>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className="text-sm font-bold text-slate-700 sm:col-span-2">Receipt message<textarea maxLength={300} rows={2} value={form.receiptMessage} onChange={(event) => updateField('receiptMessage', event.target.value)} className={`${fieldClass} py-3`} placeholder="Thank you for shopping with us!" /></label>
            <label className="text-sm font-bold text-slate-700">Terminal receipt layout<select aria-label="Terminal Receipt Layout" value={paperWidth} onChange={(event) => { setPaperWidth(event.target.value); setDirty(true); setNotice('') }} className={fieldClass}><option value="80">80 mm (Standard)</option><option value="58">58 mm (Compact)</option></select><span className="mt-1 block text-xs font-normal text-slate-500">Controls the paper width used for receipt preview and printing on this device.</span></label>
          </div>
        </div>

        {error && <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</p>}
        {notice && <p role="status" className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}
        <div className="mt-5 flex flex-wrap gap-2">
          <button type="submit" disabled={saving} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-sari-700 px-5 text-sm font-bold text-white hover:bg-sari-800 disabled:opacity-60">{saving ? <LoaderCircle size={16} className="animate-spin" /> : <Save size={16} />}{saving ? 'Saving…' : 'Save changes'}</button>
          <button type="button" disabled={saving || !dirty} onClick={cancelChanges} className="min-h-11 rounded-xl border border-slate-200 px-5 text-sm font-bold text-slate-700 disabled:opacity-50">Cancel</button>
        </div>
      </form>
    </div>
  )
}

export default function SettingsPage() {
  const { user, updateOfflineUserProfile } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const isOwner = isOwnerUser(user)
  const visibleSections = isOwner
    ? sections
    : [
        { id: 'profile', label: 'My Profile', icon: CircleUserRound },
        { id: 'sync-center', label: 'Sync Center', icon: Cloud },
      ]
  const requestedSection = searchParams.get('section')
  const activeSection = visibleSections.some((section) => section.id === requestedSection) ? requestedSection : 'profile'

  function selectSection(sectionId) {
    setSearchParams({ section: sectionId }, { replace: true })
  }

  return (
    <main className="mx-auto max-w-[1100px] p-4 pb-24 lg:p-8 lg:pb-8">
      <PageHeader
        title="Settings"
        description={isOwner
          ? 'Manage your personal account, store, staff, and local system information.'
          : 'Manage your personal profile, photo, password security, and store synchronization.'}
      />
      <div className="mt-5 grid gap-5 md:grid-cols-[220px_minmax(0,1fr)] lg:grid-cols-[240px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" aria-orientation="vertical" className="flex flex-col gap-2 md:sticky md:top-20 md:self-start" role="tablist">
          {visibleSections.map((section) => {
            const Icon = section.icon
            const selected = activeSection === section.id
            return <button key={section.id} type="button" role="tab" aria-selected={selected} onClick={() => selectSection(section.id)} className={`flex min-h-12 items-center gap-2.5 rounded-xl px-3.5 text-left text-xs font-bold transition sm:text-sm ${selected ? 'bg-sari-700 text-white shadow-sm' : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}><Icon size={17} className={`shrink-0 ${selected ? 'text-amber-300' : 'text-slate-400'}`} /><span>{section.label}</span></button>
          })}
        </nav>

        <div role="tabpanel" className="min-w-0">
          {activeSection === 'profile' && <MyProfileSettings />}
          {isOwner && activeSection === 'store' && <StoreSettings user={user} updateOfflineUserProfile={updateOfflineUserProfile} />}
          {isOwner && activeSection === 'staff' && <StaffManagement />}
          {activeSection === 'sync-center' && <SyncCenter embedded />}
        </div>
      </div>
    </main>
  )
}
