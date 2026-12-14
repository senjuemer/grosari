import { useState } from 'react'
import {
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  MapPin,
  ShieldCheck,
  Store,
  UserRound,
  X,
} from 'lucide-react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { fileToDataUrl, uploadUserAvatar, validateAvatarFile } from '../services/avatarStorage'
import {
  isValidPassword,
  isValidUsername,
  normalizeUsername,
  sanitizeUsernameInput,
} from '../utils/authCredentials'
import { normalizeNamePart } from '../utils/name'

const BUSINESS_TYPES = ['Sari-Sari Store', 'Grocery', 'Mini Mart', 'Other']

export default function SignUp() {
  const { user, registerWithUsernamePassword, activateUserSession } = useAuth()
  const navigate = useNavigate()

  const [storeName, setStoreName] = useState('')
  const [businessType, setBusinessType] = useState('Sari-Sari Store')
  const [address, setAddress] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [avatarFile, setAvatarFile] = useState(null)
  const [avatarPreview, setAvatarPreview] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [pendingRecovery, setPendingRecovery] = useState(null)
  const [copiedCode, setCopiedCode] = useState(false)

  if (user && !pendingRecovery) {
    return <Navigate to={user.needsStoreSelection ? '/stores' : user.needsOnboarding ? '/onboarding' : '/dashboard'} replace />
  }

  async function handleAvatarChange(event) {
    setError('')
    const file = event.target.files?.[0]
    if (!file) return
    try {
      validateAvatarFile(file)
      const dataUrl = await fileToDataUrl(file)
      setAvatarFile(file)
      setAvatarPreview(dataUrl || '')
    } catch (fileErr) {
      setError(fileErr.message)
      event.target.value = ''
    }
  }

  function clearAvatar() {
    setAvatarFile(null)
    setAvatarPreview('')
  }

  async function handleCopyRecoveryCode() {
    if (!pendingRecovery?.recoveryCode) return
    try {
      await globalThis.navigator?.clipboard?.writeText(pendingRecovery.recoveryCode)
      setCopiedCode(true)
      setTimeout(() => setCopiedCode(false), 2500)
    } catch {
      /* clipboard may be unavailable in test/insecure contexts */
    }
  }

  function handleContinueToDashboard() {
    if (!pendingRecovery?.user) return
    const createdUser = pendingRecovery.user
    setPendingRecovery(null)
    activateUserSession(createdUser)
    navigate(createdUser?.storeId ? '/dashboard' : '/onboarding', { replace: true })
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    if (!storeName.trim()) {
      return setError('Store name is required.')
    }
    if (!normalizeNamePart(firstName) || !normalizeNamePart(lastName)) {
      return setError('Owner first and last names are required.')
    }
    const cleanUsername = normalizeUsername(username)
    if (!cleanUsername || !isValidUsername(username)) {
      return setError('Username must be 3 to 12 English letters and numbers only.')
    }
    if (!isValidPassword(password)) {
      return setError('Password must be at least 6 characters and combine letters and numbers.')
    }
    if (password !== confirmPassword) {
      return setError('Password confirmation does not match.')
    }

    setSubmitting(true)
    try {
      const outcome = await registerWithUsernamePassword({
        deferSessionActivation: true,
        storeName: storeName.trim(),
        businessType,
        address: address.trim(),
        firstName,
        lastName,
        username: cleanUsername,
        password,
      })

      const createdUser = outcome?.user || outcome
      if (avatarFile && createdUser?.id && createdUser?.storeId) {
        await uploadUserAvatar({ user: createdUser, file: avatarFile }).catch(() => {})
      }

      if (outcome?.recoveryCode) {
        setPendingRecovery({
          user: createdUser,
          recoveryCode: outcome.recoveryCode,
          username: cleanUsername,
        })
      } else {
        activateUserSession(createdUser)
        navigate(createdUser?.storeId ? '/dashboard' : '/onboarding', { replace: true })
      }
    } catch (err) {
      setError(err.message || 'Unable to create store account.')
    } finally {
      setSubmitting(false)
    }
  }

  if (pendingRecovery) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-4 py-8 sm:px-8">
        <section
          aria-labelledby="recovery-card-title"
          className="w-full max-w-lg rounded-3xl border border-emerald-200 bg-white p-6 shadow-soft sm:p-9"
        >
          <div className="mb-5 flex items-center gap-3">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-emerald-100 text-emerald-700">
              <ShieldCheck size={24} />
            </span>
            <div>
              <h1 id="recovery-card-title" className="text-2xl font-black tracking-tight text-slate-950">
                Save Your Recovery Code
              </h1>
              <p className="text-xs font-semibold text-emerald-700">
                Account @{pendingRecovery.username} created
              </p>
            </div>
          </div>

          <p className="text-sm leading-6 text-slate-600">
            Write down or save this one-time recovery code in a safe place. Since Grosari does not require email or SMS, you will need this code to reset your password if you forget it.
          </p>

          <div className="my-6 rounded-2xl border-2 border-dashed border-emerald-300 bg-emerald-50/70 p-5 text-center">
            <p className="text-[11px] font-bold uppercase tracking-widest text-emerald-700">
              Personal Recovery Code
            </p>
            <p
              data-testid="signup-recovery-code"
              className="mt-2 select-all font-mono text-3xl font-black tracking-[0.2em] text-slate-950"
            >
              {pendingRecovery.recoveryCode}
            </p>
            <button
              type="button"
              onClick={handleCopyRecoveryCode}
              className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-xl border border-emerald-300 bg-white px-4 text-xs font-bold text-emerald-800 hover:bg-emerald-50"
            >
              {copiedCode ? <><Check size={14} /> Copied!</> : <><Copy size={14} /> Copy Code</>}
            </button>
          </div>

          <button
            type="button"
            onClick={handleContinueToDashboard}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sari-700 px-4 text-sm font-bold text-white shadow-sm hover:bg-sari-800 focus:outline-none focus:ring-4 focus:ring-sari-100"
          >
            <CheckCircle2 size={17} /> I have saved my recovery code
          </button>
        </section>
      </main>
    )
  }

  const trimmedUsername = username.trim()
  const usernameValid = !trimmedUsername || isValidUsername(trimmedUsername)
  const passwordValid = !password || isValidPassword(password)

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-4 py-8 sm:px-8">
      <section className="w-full max-w-lg rounded-3xl border border-slate-100 bg-white p-6 shadow-soft sm:p-9">
        <Link to="/login" className="mb-6 flex items-center gap-3">
          <img src="/icons/grosari-icon-192-v2.png" alt="" className="h-12 w-12 rounded-xl bg-sari-50 p-1" />
          <span>
            <span className="block font-black text-slate-900">Grosari POS</span>
            <span className="text-xs text-slate-500">New Store Owner Sign Up</span>
          </span>
        </Link>

        <div className="mb-6">
          <h1 className="text-2xl font-black tracking-tight text-slate-950 sm:text-3xl">Create your store account</h1>
          <p className="mt-1.5 text-sm leading-6 text-slate-500">
            Set up your store with a simple username and password — no SMS or email verification needed.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
              {error}
            </div>
          )}

          {/* Optional Owner Profile Picture */}
          <div className="flex items-center gap-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5">
            {avatarPreview ? (
              <img src={avatarPreview} alt="Owner preview" className="h-14 w-14 rounded-full object-cover ring-2 ring-sari-200" />
            ) : (
              <div className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-sari-100 text-sari-700">
                <Camera size={22} />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-slate-800">Owner Profile Picture (Optional)</p>
              <p className="text-[11px] text-slate-500">PNG, JPEG, or WebP · Max 2 MB</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">
                  {avatarPreview ? 'Change photo' : 'Upload photo'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleAvatarChange}
                    className="hidden"
                  />
                </label>
                {avatarPreview && (
                  <button
                    type="button"
                    onClick={clearAvatar}
                    className="inline-flex min-h-11 items-center gap-1 rounded-lg px-3 text-xs font-semibold text-rose-600 hover:bg-rose-50"
                  >
                    <X size={13} /> Remove
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block sm:col-span-2">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Store Name</span>
              <span className="relative block">
                <Store size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={storeName}
                  onChange={(e) => setStoreName(e.target.value)}
                  placeholder="e.g. Nanay Nena Store"
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-3 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
                />
              </span>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">First Name</span>
              <span className="relative block">
                <UserRound size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  required
                  maxLength={60}
                  autoComplete="given-name"
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  placeholder="e.g. Elena"
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-3 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
                />
              </span>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Last Name</span>
              <span className="relative block">
                <UserRound size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  required
                  maxLength={60}
                  autoComplete="family-name"
                  value={lastName}
                  onChange={(e) => setLastName(e.target.value)}
                  placeholder="e.g. Santos"
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-3 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
                />
              </span>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Business Type</span>
              <select
                value={businessType}
                onChange={(e) => setBusinessType(e.target.value)}
                className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
              >
                {BUSINESS_TYPES.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Store Address (Optional)</span>
              <span className="relative block">
                <MapPin size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  maxLength={500}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Barangay / City"
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-3 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
                />
              </span>
            </label>
          </div>

          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Username</span>
            <span className="relative block">
              <KeyRound size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                id="signup-username"
                type="text"
                required
                maxLength={12}
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(sanitizeUsernameInput(e.target.value))}
                placeholder="e.g. nanaynena1"
                className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-3 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
              />
            </span>
            <span className={`mt-1 block text-xs ${usernameValid ? 'text-slate-500' : 'font-semibold text-rose-600'}`}>
              3–12 English letters and numbers only (no spaces or symbols).{trimmedUsername ? ` Handle: @${trimmedUsername.toLowerCase()}` : ''}
            </span>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Password</span>
            <span className="relative block">
              <Lock size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                id="signup-password"
                type={showPassword ? 'text' : 'password'}
                required
                maxLength={64}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 6 chars with letters & numbers"
                className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-12 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </span>
            <span className={`mt-1 block text-xs ${passwordValid ? 'text-slate-500' : 'font-semibold text-rose-600'}`}>
              Combine English letters and numbers (minimum 6 characters).
            </span>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Confirm Password</span>
            <span className="relative block">
              <Lock size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                id="signup-confirm-password"
                type={showConfirmPassword ? 'text' : 'password'}
                required
                maxLength={64}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your password"
                className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-12 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
              />
              <button
                type="button"
                aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                onClick={() => setShowConfirmPassword((prev) => !prev)}
                className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                {showConfirmPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </span>
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sari-700 px-4 text-sm font-bold text-white shadow-sm hover:bg-sari-800 focus:outline-none focus:ring-4 focus:ring-sari-100 disabled:cursor-wait disabled:opacity-60"
          >
            {submitting ? 'Creating store account…' : 'Create Store & Sign In'}
          </button>
        </form>

        <p className="mt-5 text-center text-sm text-slate-500">
          Already have an account? <Link to="/login" className="inline-flex min-h-11 items-center px-1 font-bold text-sari-700">Sign in</Link>
        </p>
      </section>
    </main>
  )
}
