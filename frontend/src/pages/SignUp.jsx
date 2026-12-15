import { useState } from 'react'
import {
  Camera,
  Eye,
  EyeOff,
  HelpCircle,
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
import ImageCropModal from '../components/common/ImageCropModal'
import { fileToDataUrl, uploadUserAvatar, validateAvatarFile } from '../services/avatarStorage'
import {
  CUSTOM_SECURITY_QUESTION_OPTION,
  SECURITY_QUESTIONS,
  isValidPassword,
  isValidSecurityAnswer,
  isValidSecurityQuestion,
  isValidUsername,
  normalizeSecurityAnswer,
  normalizeSecurityQuestion,
  normalizeUsername,
  sanitizeUsernameInput,
} from '../utils/authCredentials'
import { normalizeNamePart } from '../utils/name'

const BUSINESS_TYPES = ['Sari-Sari Store', 'Grocery', 'Mini Mart', 'Other']
const fieldClass = 'min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-3 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm'

export default function SignUp() {
  const { user, registerWithUsernamePassword } = useAuth()
  const navigate = useNavigate()

  const [storeName, setStoreName] = useState('')
  const [businessType, setBusinessType] = useState('Sari-Sari Store')
  const [address, setAddress] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [selectedQuestion, setSelectedQuestion] = useState(SECURITY_QUESTIONS[0])
  const [customQuestion, setCustomQuestion] = useState('')
  const [securityAnswer, setSecurityAnswer] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [showSecurityAnswer, setShowSecurityAnswer] = useState(false)
  const [avatarFile, setAvatarFile] = useState(null)
  const [avatarPreview, setAvatarPreview] = useState('')
  const [cropFile, setCropFile] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [error, setError] = useState('')

  if (user) {
    return <Navigate to={user.needsStoreSelection ? '/stores' : user.needsOnboarding ? '/onboarding' : '/dashboard'} replace />
  }

  async function handleAvatarChange(event) {
    setError('')
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      validateAvatarFile(file)
      setCropFile(file)
    } catch (fileErr) {
      setError(fileErr.message)
    }
  }

  async function handleAvatarCropConfirm({ file: croppedFile, dataUrl }) {
    setCropFile(null)
    if (!croppedFile && !dataUrl) return
    setError('')
    try {
      const resolvedUrl = dataUrl || (croppedFile ? await fileToDataUrl(croppedFile) : '')
      setAvatarFile(croppedFile || null)
      setAvatarPreview(resolvedUrl || '')
    } catch (cropErr) {
      setError(cropErr.message || 'Could not process profile picture.')
    }
  }

  function clearAvatar() {
    setAvatarFile(null)
    setAvatarPreview('')
    setCropFile(null)
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setStatusMessage('')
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
    const resolvedQuestion = selectedQuestion === CUSTOM_SECURITY_QUESTION_OPTION
      ? normalizeSecurityQuestion(customQuestion)
      : normalizeSecurityQuestion(selectedQuestion)
    if (!isValidSecurityQuestion(resolvedQuestion)) {
      return setError('Security question must be between 5 and 200 characters.')
    }
    const cleanSecurityAnswer = normalizeSecurityAnswer(securityAnswer)
    if (!isValidSecurityAnswer(cleanSecurityAnswer)) {
      return setError('Security answer must be at least 2 characters.')
    }

    setSubmitting(true)
    try {
      const createdUser = await registerWithUsernamePassword({
        storeName: storeName.trim(),
        businessType,
        address: address.trim(),
        firstName,
        lastName,
        username: cleanUsername,
        password,
        securityQuestion: resolvedQuestion,
        securityAnswer: cleanSecurityAnswer,
        onStatusChange: (msg) => setStatusMessage(msg),
      })

      if (avatarFile && createdUser?.id && createdUser?.storeId) {
        await uploadUserAvatar({ user: createdUser, file: avatarFile }).catch(() => {})
      }

      navigate(createdUser?.storeId ? '/dashboard' : '/onboarding', { replace: true })
    } catch (err) {
      setStatusMessage('')
      setError(err?.message || 'Unable to create store account.')
    } finally {
      setSubmitting(false)
    }
  }

  const trimmedUsername = username.trim()
  const usernameValid = !trimmedUsername || isValidUsername(trimmedUsername)
  const passwordValid = !password || isValidPassword(password)
  const isCustomQuestion = selectedQuestion === CUSTOM_SECURITY_QUESTION_OPTION

  return (
    <main className="flex min-h-dvh flex-col bg-slate-50">
      {/* Compact Emerald Mobile Header */}
      <header className="flex items-center justify-between bg-gradient-to-r from-emerald-800 via-sari-700 to-emerald-700 px-4 py-3.5 text-white shadow-sm md:hidden">
        <Link to="/login" className="flex min-w-0 items-center gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-xl bg-white p-1 shadow-sm">
            <img src="/icons/grosari-icon-192-v2.png" alt="Grosari POS" className="h-full w-full object-contain" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-black leading-tight">Grosari POS</p>
            <p className="truncate text-[10px] font-semibold text-emerald-100">Sari-Sari &amp; Grocery</p>
          </div>
        </Link>
        <span className="shrink-0 rounded-full border border-amber-300/60 bg-amber-400 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-950">
          Create Account
        </span>
      </header>

      <div className="flex flex-1 items-center justify-center px-4 py-6 sm:px-8 sm:py-10">
        <section className="w-full max-w-xl rounded-3xl border border-slate-200 bg-white p-5 shadow-soft sm:p-8">
          <Link to="/login" className="mb-6 hidden items-center gap-3 md:flex">
            <img src="/icons/grosari-icon-192-v2.png" alt="" className="h-12 w-12 rounded-xl border border-emerald-200 bg-sari-50 p-1" />
            <span>
              <span className="block font-black text-slate-950">Grosari POS</span>
              <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold text-amber-900">New Store Owner Sign Up</span>
            </span>
          </Link>

        <div className="mb-6">
          <h1 className="text-2xl font-black tracking-tight text-slate-950 sm:text-3xl">Create your store account</h1>
          <p className="mt-1.5 text-sm leading-6 text-slate-500">
            Set up your store with a username, password, and security question — no email or SMS needed.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
              {error}
            </div>
          )}
          {statusMessage && !error && (
            <div role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
              {statusMessage}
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
                  className={fieldClass}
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
                  className={fieldClass}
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
                  className={fieldClass}
                />
              </span>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Business Type</span>
              <select
                value={businessType}
                onChange={(e) => setBusinessType(e.target.value)}
                className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-3 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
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
                  className={fieldClass}
                />
              </span>
            </label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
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
                  spellCheck={false}
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(sanitizeUsernameInput(e.target.value))}
                  placeholder="e.g. nanaynena1"
                  className={fieldClass}
                />
              </span>
              <span className={`mt-1 block text-xs ${usernameValid ? 'text-slate-500' : 'font-semibold text-rose-600'}`}>
                3–12 English letters and numbers only.{trimmedUsername ? ` Handle: @${trimmedUsername.toLowerCase()}` : ''}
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
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-12 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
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

            <label className="block sm:col-span-2">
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
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-12 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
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
          </div>

          <div className="grid gap-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold text-slate-700">
                <HelpCircle size={16} className="text-sari-700" />
                Security Question
              </span>
              <select
                id="signup-security-question"
                value={selectedQuestion}
                onChange={(e) => setSelectedQuestion(e.target.value)}
                className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-3 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
              >
                {SECURITY_QUESTIONS.map((question) => (
                  <option key={question} value={question}>{question}</option>
                ))}
                <option value={CUSTOM_SECURITY_QUESTION_OPTION}>Write my own question</option>
              </select>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Security Answer</span>
              <span className="relative block">
                <ShieldCheck size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  id="signup-security-answer"
                  type={showSecurityAnswer ? 'text' : 'password'}
                  required
                  maxLength={200}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="off"
                  value={securityAnswer}
                  onChange={(e) => setSecurityAnswer(e.target.value)}
                  placeholder="Enter your answer (not case-sensitive)"
                  className="min-h-12 w-full rounded-xl border border-slate-200 bg-white pl-10 pr-12 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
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

            {isCustomQuestion && (
              <label className="block sm:col-span-2">
                <span className="mb-1.5 block text-sm font-semibold text-slate-700">Custom Security Question</span>
                <input
                  id="signup-custom-security-question"
                  type="text"
                  required
                  maxLength={200}
                  value={customQuestion}
                  onChange={(e) => setCustomQuestion(e.target.value)}
                  placeholder="Write your own recovery question"
                  className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-3 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
                />
              </label>
            )}

            <p className="text-xs text-slate-500 sm:col-span-2">
              Used to reset your password if you forget it — no email needed.
            </p>
          </div>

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
      </div>

      <ImageCropModal
        open={Boolean(cropFile)}
        file={cropFile}
        mode="avatar"
        aspectLabel="1:1"
        title="Crop owner profile picture"
        outputSize={512}
        onCancel={() => setCropFile(null)}
        onConfirm={handleAvatarCropConfirm}
      />
    </main>
  )
}
