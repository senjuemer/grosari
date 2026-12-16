import { useEffect, useState } from 'react'
import {
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  LoaderCircle,
  Lock,
  Save,
  ShieldCheck,
  Trash2,
  Upload,
  UserRound,
} from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import { deleteUserAvatar, uploadUserAvatar, useUserProfile } from '../../services/avatarStorage'
import { updateLocalOwnerProfile } from '../../services/mobilePinAuth'
import ImageCropModal from '../common/ImageCropModal'
import {
  CUSTOM_SECURITY_QUESTION_OPTION,
  SECURITY_QUESTIONS,
  formatUsernameHandle,
  isValidPassword,
  isValidSecurityAnswer,
  isValidSecurityQuestion,
  isValidUsername,
  normalizeSecurityAnswer,
  normalizeSecurityQuestion,
  sanitizeUsernameInput,
} from '../../utils/authCredentials'
import { formatFullName, normalizeNamePart } from '../../utils/name'
import { isOwnerUser } from '../../utils/userRole'

const fieldClass = 'mt-2 min-h-12 w-full rounded-xl border border-slate-200 px-4 text-base font-normal outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm'

function resolveInitialQuestionState(currentQuestion) {
  const clean = normalizeSecurityQuestion(currentQuestion)
  if (!clean) {
    return { selected: SECURITY_QUESTIONS[0], custom: '' }
  }
  if (SECURITY_QUESTIONS.includes(clean)) {
    return { selected: clean, custom: '' }
  }
  return { selected: CUSTOM_SECURITY_QUESTION_OPTION, custom: clean }
}

export default function MyProfileSettings() {
  const {
    user,
    updateOfflineUserProfile,
    verifyCurrentPassword,
    changePasswordWithCurrent,
    updateSecurityQuestion,
  } = useAuth()
  const profile = useUserProfile(user)

  // Personal Information state
  const [firstName, setFirstName] = useState(user?.firstName || '')
  const [lastName, setLastName] = useState(user?.lastName || '')
  const [username, setUsername] = useState(user?.username || '')
  const [busy, setBusy] = useState(false)
  const [cropFile, setCropFile] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  // Privacy & Security — 2-step Password Change state
  const [currentPassword, setCurrentPassword] = useState('')
  const [verifiedPassword, setVerifiedPassword] = useState('')
  const [showCurrentPassword, setShowCurrentPassword] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [passwordBusy, setPasswordBusy] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const [passwordNotice, setPasswordNotice] = useState('')

  // Privacy & Security — Secondary collapsible Security Question & Answer state
  const [showRecoveryForm, setShowRecoveryForm] = useState(false)
  const initialQuestionState = resolveInitialQuestionState(user?.securityQuestion)
  const [secCurrentPassword, setSecCurrentPassword] = useState('')
  const [showSecCurrentPassword, setShowSecCurrentPassword] = useState(false)
  const [selectedQuestion, setSelectedQuestion] = useState(initialQuestionState.selected)
  const [customQuestion, setCustomQuestion] = useState(initialQuestionState.custom)
  const [securityAnswer, setSecurityAnswer] = useState('')
  const [showSecurityAnswer, setShowSecurityAnswer] = useState(false)
  const [securityBusy, setSecurityBusy] = useState(false)
  const [securityError, setSecurityError] = useState('')
  const [securityNotice, setSecurityNotice] = useState('')

  useEffect(() => {
    setFirstName(user?.firstName || '')
    setLastName(user?.lastName || '')
    setUsername(user?.username || '')
    const resolved = resolveInitialQuestionState(user?.securityQuestion)
    setSelectedQuestion(resolved.selected)
    setCustomQuestion(resolved.custom)
  }, [user?.firstName, user?.lastName, user?.username, user?.securityQuestion])

  async function handleSave(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!normalizeNamePart(firstName) || !normalizeNamePart(lastName)) {
      return setError('First and last names are required.')
    }
    if (username && !isValidUsername(username)) {
      return setError('Username must be 3 to 12 English letters and numbers only.')
    }
    setBusy(true)
    try {
      const saved = await updateLocalOwnerProfile({
        user,
        firstName,
        lastName,
        ...(username ? { username } : {}),
      })
      updateOfflineUserProfile(saved)
      setFirstName(saved.firstName)
      setLastName(saved.lastName)
      if (saved.username) setUsername(saved.username)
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
    setError('')
    setNotice('')
  }

  async function handlePhotoSelect(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    setNotice('')
    const mime = String(file.type || '').toLowerCase()
    if (mime && !['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(mime)) {
      setError('Only PNG, JPEG, or WebP images are allowed.')
      return
    }
    if (Number(file.size || 0) > 15 * 1024 * 1024) {
      setError('Profile picture source file must be 15 MB or smaller.')
      return
    }
    setCropFile(file)
  }

  async function handleCroppedPhotoConfirm({ file: croppedFile }) {
    if (!croppedFile) return
    setCropFile(null)
    setError('')
    setNotice('')
    setBusy(true)
    try {
      const uploaded = await uploadUserAvatar({ user, file: croppedFile, previousAvatarPath: profile.avatarPath })
      updateOfflineUserProfile({
        avatarPath: uploaded?.avatarPath ?? null,
        profile_picture: uploaded?.avatarPath ?? null,
        avatarUrl: uploaded?.avatarUrl ?? null,
      })
      await profile.refresh()
      setNotice('Profile picture saved.')
    } catch (requestError) {
      setError(requestError?.message || 'Unable to save profile picture.')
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
      updateOfflineUserProfile({ avatarPath: null, profile_picture: null, avatarUrl: null })
      await profile.refresh()
      setNotice('Profile picture removed.')
    } catch (requestError) {
      setError(requestError?.message || 'Unable to remove profile picture.')
    } finally {
      setBusy(false)
    }
  }

  async function handleVerifyCurrentPassword(event) {
    event.preventDefault()
    setPasswordError('')
    setPasswordNotice('')
    if (!currentPassword) {
      return setPasswordError('Enter your current password.')
    }
    setPasswordBusy(true)
    try {
      await verifyCurrentPassword({ currentPassword })
      setVerifiedPassword(currentPassword)
      setPasswordNotice('Current password verified. Enter your new password below.')
    } catch (err) {
      setVerifiedPassword('')
      setPasswordError(err?.message || 'Current password is incorrect.')
    } finally {
      setPasswordBusy(false)
    }
  }

  async function handleChangePassword(event) {
    event.preventDefault()
    setPasswordError('')
    setPasswordNotice('')
    if (!verifiedPassword) {
      return setPasswordError('Verify your current password first.')
    }
    if (!isValidPassword(newPassword)) {
      return setPasswordError('New password must be at least 6 characters and combine letters and numbers.')
    }
    if (newPassword !== confirmPassword) {
      return setPasswordError('Password confirmation does not match.')
    }
    setPasswordBusy(true)
    try {
      await changePasswordWithCurrent({
        currentPassword: verifiedPassword,
        newPassword,
      })
      setCurrentPassword('')
      setVerifiedPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPasswordNotice('Password updated successfully.')
    } catch (err) {
      setPasswordError(err?.message || 'Could not update your password.')
    } finally {
      setPasswordBusy(false)
    }
  }

  async function handleSecuritySave(event) {
    event.preventDefault()
    setSecurityError('')
    setSecurityNotice('')
    const activeCurrentPassword = verifiedPassword || secCurrentPassword
    if (!activeCurrentPassword) {
      return setSecurityError('Enter your current password to update your recovery question.')
    }
    const resolvedQuestion = selectedQuestion === CUSTOM_SECURITY_QUESTION_OPTION
      ? normalizeSecurityQuestion(customQuestion)
      : normalizeSecurityQuestion(selectedQuestion)
    if (!isValidSecurityQuestion(resolvedQuestion)) {
      return setSecurityError('Security question must be between 5 and 200 characters.')
    }
    const cleanAnswer = normalizeSecurityAnswer(securityAnswer)
    if (!isValidSecurityAnswer(cleanAnswer)) {
      return setSecurityError('Security answer must be at least 2 characters.')
    }

    setSecurityBusy(true)
    try {
      await updateSecurityQuestion({
        currentPassword: activeCurrentPassword,
        securityQuestion: resolvedQuestion,
        securityAnswer: cleanAnswer,
      })
      setSecCurrentPassword('')
      setSecurityAnswer('')
      setSecurityNotice('Password recovery question updated.')
    } catch (requestError) {
      setSecurityError(requestError.message || 'Unable to update your security question.')
    } finally {
      setSecurityBusy(false)
    }
  }

  const isOwner = isOwnerUser(user)
  const roleLabel = isOwner ? 'Owner' : 'Cashier'
  const displayName = profile.displayName || formatFullName(user) || roleLabel
  const handle = formatUsernameHandle(profile.username || user?.username || username)
  const isCustomQuestion = selectedQuestion === CUSTOM_SECURITY_QUESTION_OPTION
  const isStep2Unlocked = Boolean(verifiedPassword)

  return (
    <section className="space-y-5" aria-labelledby="owner-profile-title">
      <header className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-sari-50 text-sari-700"><UserRound size={21} /></span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="owner-profile-title" className="text-xl font-black text-slate-900">My Profile</h2>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-extrabold ${isOwner ? 'bg-amber-400 text-slate-950' : 'bg-emerald-100 text-emerald-800'}`}>
                {roleLabel}
              </span>
            </div>
            <p className="mt-1 text-sm leading-6 text-slate-500">Manage your profile picture, personal details, and password security.</p>
          </div>
        </div>
      </header>

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">{error}</p>}
      {notice && <p role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800"><CheckCircle2 size={16} />{notice}</p>}

      <form onSubmit={handleSave} className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-6">
        <h3 className="font-black text-slate-900">Personal information</h3>

        {/* Profile Picture at top of Personal Information */}
        <div className="mt-4 flex flex-col gap-4 rounded-2xl border border-slate-100 bg-slate-50/70 p-4 sm:flex-row sm:items-center sm:justify-between" aria-label="Profile picture">
          <div className="flex min-w-0 items-center gap-3.5">
            {profile.avatarUrl
              ? <img src={profile.avatarUrl} alt={`${displayName} profile`} className="h-16 w-16 shrink-0 rounded-full object-cover ring-2 ring-sari-200" />
              : <span className="grid h-16 w-16 shrink-0 place-items-center rounded-full bg-sari-100 text-lg font-black text-sari-800">{profile.initials}</span>}
            <div className="min-w-0">
              <p className="truncate font-bold text-slate-900">{displayName}</p>
              <p className="text-sm text-slate-500">{handle || roleLabel}</p>
              <p className="mt-0.5 text-xs text-slate-400">PNG, JPEG, or WebP · crop & zoom before saving.</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <label className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl bg-sari-700 px-4 text-sm font-bold text-white hover:bg-sari-800 ${busy ? 'pointer-events-none opacity-60' : ''}`}>
              <Upload size={15} />
              {profile.avatarUrl ? 'Change photo' : 'Upload photo'}
              <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={handlePhotoSelect} className="sr-only" />
            </label>
            {profile.avatarUrl && (
              <button type="button" disabled={busy} onClick={() => void handlePhotoDelete()} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-rose-200 bg-white px-4 text-sm font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-60">
                <Trash2 size={15} />Remove
              </button>
            )}
          </div>
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-bold text-slate-700">First Name<input required maxLength={60} value={firstName} onChange={(event) => setFirstName(event.target.value)} className={fieldClass} autoComplete="given-name" /></label>
          <label className="text-sm font-bold text-slate-700">Last Name<input required maxLength={60} value={lastName} onChange={(event) => setLastName(event.target.value)} className={fieldClass} autoComplete="family-name" /></label>
          <label className="text-sm font-bold text-slate-700 sm:col-span-2">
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
        </div>
        <div className="mt-5 flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-sari-700 px-5 text-sm font-bold text-white hover:bg-sari-800 disabled:opacity-60">{busy ? <LoaderCircle size={16} className="animate-spin" /> : <Save size={16} />}Save changes</button>
          <button type="button" disabled={busy} onClick={handleCancel} className="min-h-11 rounded-xl border border-slate-200 px-5 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60">Cancel</button>
        </div>
      </form>

      {/* Privacy & Security Section */}
      <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-6" aria-label="Privacy & Security">
        <div className="flex items-center gap-2">
          <ShieldCheck size={19} className="text-sari-700" />
          <h3 className="font-black text-slate-900">Privacy &amp; Security</h3>
        </div>
        <p className="text-xs leading-5 text-slate-500">
          Verify your current password to unlock password changes or update your recovery question.
        </p>

        {passwordError && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">{passwordError}</p>}
        {passwordNotice && <p role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800"><CheckCircle2 size={16} />{passwordNotice}</p>}

        {!isStep2Unlocked ? (
          <form onSubmit={handleVerifyCurrentPassword} className="space-y-4">
            <label className="block text-sm font-bold text-slate-700">
              Current Password
              <span className="relative mt-2 block">
                <Lock size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  id="privacy-current-password"
                  type={showCurrentPassword ? 'text' : 'password'}
                  required
                  maxLength={64}
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => {
                    setCurrentPassword(event.target.value)
                    setPasswordError('')
                  }}
                  placeholder="Enter your current password"
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-12 text-base font-normal outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
                />
                <button
                  type="button"
                  aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                  onClick={() => setShowCurrentPassword((prev) => !prev)}
                  className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  {showCurrentPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
            </label>
            <button
              type="submit"
              disabled={passwordBusy}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-sari-700 px-5 text-sm font-bold text-white hover:bg-sari-800 disabled:opacity-60"
            >
              {passwordBusy && <LoaderCircle size={16} className="animate-spin" />}
              Verify Current Password
            </button>
          </form>
        ) : (
          <form onSubmit={handleChangePassword} className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800">
                <CheckCircle2 size={15} /> Current password verified
              </span>
              <button
                type="button"
                onClick={() => {
                  setVerifiedPassword('')
                  setNewPassword('')
                  setConfirmPassword('')
                  setPasswordNotice('')
                }}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800"
              >
                Lock step 2
              </button>
            </div>

            <label className="block text-sm font-bold text-slate-700">
              New Password
              <span className="relative mt-2 block">
                <Lock size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  id="privacy-new-password"
                  type={showNewPassword ? 'text' : 'password'}
                  required
                  maxLength={64}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  placeholder="Letters + numbers (min 6 chars)"
                  className="min-h-12 w-full rounded-xl border border-slate-200 bg-white pl-10 pr-12 text-base font-normal outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
                />
                <button
                  type="button"
                  aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                  onClick={() => setShowNewPassword((prev) => !prev)}
                  className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  {showNewPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
            </label>

            <label className="block text-sm font-bold text-slate-700">
              Confirm New Password
              <span className="relative mt-2 block">
                <Lock size={17} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  id="privacy-confirm-password"
                  type={showConfirmPassword ? 'text' : 'password'}
                  required
                  maxLength={64}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  placeholder="Re-enter your new password"
                  className="min-h-12 w-full rounded-xl border border-slate-200 bg-white pl-10 pr-12 text-base font-normal outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
                />
                <button
                  type="button"
                  aria-label={showConfirmPassword ? 'Hide confirm new password' : 'Show confirm new password'}
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  {showConfirmPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
            </label>

            <button
              type="submit"
              disabled={passwordBusy}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-sari-700 px-5 text-sm font-bold text-white hover:bg-sari-800 disabled:opacity-60"
            >
              {passwordBusy ? <LoaderCircle size={16} className="animate-spin" /> : <Save size={16} />}
              Change Password
            </button>
          </form>
        )}

        {/* Secondary collapsible Password Recovery Question sub-card */}
        <div className="border-t border-slate-100 pt-4">
          <button
            type="button"
            aria-expanded={showRecoveryForm}
            onClick={() => setShowRecoveryForm((open) => !open)}
            className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-left text-sm font-bold text-slate-800 hover:bg-slate-100/70"
          >
            <span>
              Password Recovery Question
              <span className="mt-0.5 block text-xs font-normal text-slate-500">
                Current: {user?.securityQuestion || 'Not set yet'}
              </span>
            </span>
            <ChevronDown size={17} className={`shrink-0 text-slate-500 transition ${showRecoveryForm ? 'rotate-180' : ''}`} />
          </button>

          {showRecoveryForm && (
            <form onSubmit={handleSecuritySave} className="mt-4 space-y-4 rounded-xl border border-slate-100 bg-slate-50/40 p-4">
              {securityError && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">{securityError}</p>}
              {securityNotice && <p role="status" className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800"><CheckCircle2 size={16} />{securityNotice}</p>}

              {!isStep2Unlocked && (
                <label className="block text-sm font-bold text-slate-700">
                  Current Password (for recovery update)
                  <span className="relative mt-2 block">
                    <input
                      type={showSecCurrentPassword ? 'text' : 'password'}
                      required
                      maxLength={64}
                      autoComplete="current-password"
                      value={secCurrentPassword}
                      onChange={(event) => setSecCurrentPassword(event.target.value)}
                      placeholder="Enter your current password"
                      className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 pr-12 text-base font-normal outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
                    />
                    <button
                      type="button"
                      aria-label={showSecCurrentPassword ? 'Hide recovery password' : 'Show recovery password'}
                      onClick={() => setShowSecCurrentPassword((prev) => !prev)}
                      className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      {showSecCurrentPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </span>
                </label>
              )}

              <label className="block text-sm font-bold text-slate-700">
                Security Question
                <select
                  value={selectedQuestion}
                  onChange={(event) => setSelectedQuestion(event.target.value)}
                  className={`${fieldClass} bg-white`}
                >
                  {SECURITY_QUESTIONS.map((question) => (
                    <option key={question} value={question}>{question}</option>
                  ))}
                  <option value={CUSTOM_SECURITY_QUESTION_OPTION}>Write my own question</option>
                </select>
              </label>

              {isCustomQuestion && (
                <label className="block text-sm font-bold text-slate-700">
                  Custom Security Question
                  <input
                    type="text"
                    required
                    maxLength={200}
                    value={customQuestion}
                    onChange={(event) => setCustomQuestion(event.target.value)}
                    placeholder="Write your own recovery question"
                    className={`${fieldClass} bg-white`}
                  />
                </label>
              )}

              <label className="block text-sm font-bold text-slate-700">
                New Security Answer
                <span className="relative mt-2 block">
                  <input
                    type={showSecurityAnswer ? 'text' : 'password'}
                    required
                    maxLength={200}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    autoComplete="off"
                    value={securityAnswer}
                    onChange={(event) => setSecurityAnswer(event.target.value)}
                    placeholder="Enter your answer (not case-sensitive)"
                    className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 pr-12 text-base font-normal outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
                  />
                  <button
                    type="button"
                    aria-label={showSecurityAnswer ? 'Hide security answer' : 'Show security answer'}
                    onClick={() => setShowSecurityAnswer((prev) => !prev)}
                    className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    {showSecurityAnswer ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </span>
              </label>

              <button type="submit" disabled={securityBusy} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-sari-700 px-5 text-sm font-bold text-white hover:bg-sari-800 disabled:opacity-60">
                {securityBusy ? <LoaderCircle size={16} className="animate-spin" /> : <Save size={16} />}
                Update Security Question
              </button>
            </form>
          )}
        </div>
      </section>

      <ImageCropModal
        open={Boolean(cropFile)}
        file={cropFile}
        mode="avatar"
        title="Crop profile picture"
        outputSize={512}
        outputType="image/jpeg"
        onCancel={() => setCropFile(null)}
        onConfirm={handleCroppedPhotoConfirm}
      />
    </section>
  )
}
