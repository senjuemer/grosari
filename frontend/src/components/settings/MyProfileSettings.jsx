import { useEffect, useState } from 'react'
import { Camera, CheckCircle2, LoaderCircle, Save, Trash2, Upload, UserRound } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import { deleteUserAvatar, uploadUserAvatar, useUserProfile } from '../../services/avatarStorage'
import { updateLocalOwnerProfile } from '../../services/mobilePinAuth'
import { formatUsernameHandle, isValidEmail, isValidUsername, sanitizeUsernameInput } from '../../utils/authCredentials'
import { formatFullName, normalizeNamePart } from '../../utils/name'

const fieldClass = 'mt-2 min-h-12 w-full rounded-xl border border-slate-200 px-4 text-base font-normal outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm'

export default function MyProfileSettings() {
  const { user, updateOfflineUserProfile } = useAuth()
  const profile = useUserProfile(user)
  const [firstName, setFirstName] = useState(user?.firstName || '')
  const [lastName, setLastName] = useState(user?.lastName || '')
  const [username, setUsername] = useState(user?.username || '')
  const [email, setEmail] = useState(user?.email || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    setFirstName(user?.firstName || '')
    setLastName(user?.lastName || '')
    setUsername(user?.username || '')
    setEmail(user?.email || '')
  }, [user?.firstName, user?.lastName, user?.username, user?.email])

  async function handleSave(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!normalizeNamePart(firstName) || !normalizeNamePart(lastName)) {
      return setError('Owner first and last names are required.')
    }
    if (username && !isValidUsername(username)) {
      return setError('Username must be 3 to 12 English letters and numbers only.')
    }
    if (email && !isValidEmail(email)) {
      return setError('Enter a valid email address.')
    }
    setBusy(true)
    try {
      const saved = await updateLocalOwnerProfile({
        user,
        firstName,
        lastName,
        ...(username ? { username } : {}),
        ...(email ? { email } : {}),
      })
      updateOfflineUserProfile(saved)
      setFirstName(saved.firstName)
      setLastName(saved.lastName)
      if (saved.username) setUsername(saved.username)
      if (saved.email) setEmail(saved.email)
      setNotice('Profile saved. Your password was not changed.')
    } catch (requestError) {
      setError(requestError.message || 'Could not save your profile.')
    } finally {
      setBusy(false)
    }
  }

  function handleCancel() {
    setFirstName(user?.firstName || '')
    setLastName(user?.lastName || '')
    setUsername(user?.username || '')
    setEmail(user?.email || '')
    setError('')
    setNotice('')
  }

  async function handlePhotoSelect(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const uploaded = await uploadUserAvatar({ user, file, previousAvatarPath: profile.avatarPath })
      updateOfflineUserProfile({ avatarPath: uploaded.avatarPath })
      await profile.refresh()
      setNotice('Profile picture saved.')
    } catch (requestError) {
      setError(requestError.message || 'Unable to save profile picture.')
    } finally {
      setBusy(false)
    }
  }

  async function handlePhotoDelete() {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await deleteUserAvatar({ user, avatarPath: profile.avatarPath })
      updateOfflineUserProfile({ avatarPath: null })
      await profile.refresh()
      setNotice('Profile picture removed.')
    } catch (requestError) {
      setError(requestError.message || 'Unable to remove profile picture.')
    } finally {
      setBusy(false)
    }
  }

  const displayName = profile.displayName || formatFullName(user) || 'Store Owner'
  const handle = formatUsernameHandle(profile.username || user?.username || username)
  const displayEmail = profile.email || user?.email || email
  return (
    <section className="space-y-5" aria-labelledby="owner-profile-title">
      <header className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-sari-50 text-sari-700"><UserRound size={21} /></span>
        <div>
          <h2 id="owner-profile-title" className="text-xl font-black text-slate-900">Profile</h2>
          <p className="mt-1 text-sm leading-6 text-slate-500">Manage your personal details, recovery email, and profile photo.</p>
        </div>
      </header>

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">{error}</p>}
      {notice && <p role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800"><CheckCircle2 size={16} />{notice}</p>}

      <form onSubmit={handleSave} className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
        <h3 className="font-black text-slate-900">Personal information</h3>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-bold text-slate-700">First Name<input required maxLength={60} value={firstName} onChange={(event) => setFirstName(event.target.value)} className={fieldClass} autoComplete="given-name" /></label>
          <label className="text-sm font-bold text-slate-700">Last Name<input required maxLength={60} value={lastName} onChange={(event) => setLastName(event.target.value)} className={fieldClass} autoComplete="family-name" /></label>
          <label className="text-sm font-bold text-slate-700">
            Username
            <input
              maxLength={12}
              autoCapitalize="none"
              autoCorrect="off"
              value={username}
              onChange={(event) => setUsername(sanitizeUsernameInput(event.target.value))}
              className={fieldClass}
              autoComplete="username"
              aria-describedby="owner-username-format"
            />
            <span id="owner-username-format" className="mt-1 block text-xs font-normal text-slate-500">
              {handle ? `Signed in as ${handle}` : '3–12 English letters and numbers only.'}
            </span>
          </label>
          <label className="text-sm font-bold text-slate-700">
            Email Address
            <input
              type="email"
              inputMode="email"
              maxLength={254}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={fieldClass}
              autoComplete="email"
            />
          </label>
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-sari-700 px-5 text-sm font-bold text-white hover:bg-sari-800 disabled:opacity-60">{busy ? <LoaderCircle size={16} className="animate-spin" /> : <Save size={16} />}Save changes</button>
          <button type="button" disabled={busy} onClick={handleCancel} className="min-h-11 rounded-xl border border-slate-200 px-5 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60">Cancel</button>
        </div>
      </form>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6" aria-label="Profile picture">
        <h3 className="font-black text-slate-900">Profile picture</h3>
        <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            {profile.avatarUrl ? <img src={profile.avatarUrl} alt={`${displayName} profile`} className="h-16 w-16 shrink-0 rounded-full object-cover" /> : <span className="grid h-16 w-16 shrink-0 place-items-center rounded-full bg-sari-100 text-lg font-black text-sari-800">{profile.initials}</span>}
            <div className="min-w-0">
              <p className="truncate font-bold text-slate-900">{displayName}</p>
              <p className="text-sm text-slate-500">{handle || 'Store Owner'}</p>
              {displayEmail && <p className="truncate text-xs text-slate-400">{displayEmail}</p>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <label className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-sari-700 px-4 text-sm font-bold text-white hover:bg-sari-800 ${busy ? 'pointer-events-none opacity-60' : ''}`}><Upload size={15} />{profile.avatarUrl ? 'Change photo' : 'Upload photo'}<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={handlePhotoSelect} className="sr-only" /></label>
            {profile.avatarUrl && <button type="button" disabled={busy} onClick={() => void handlePhotoDelete()} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-rose-200 px-4 text-sm font-bold text-rose-700 disabled:opacity-60"><Trash2 size={15} />Remove</button>}
          </div>
        </div>
        <p className="mt-3 text-xs leading-5 text-slate-500">PNG, JPEG, or WebP up to 2 MB.</p>
      </section>
    </section>
  )
}
