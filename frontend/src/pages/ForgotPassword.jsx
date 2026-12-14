import { useState } from 'react'
import {
  ArrowLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldCheck,
  UserRound,
} from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import {
  isValidPassword,
  normalizeRecoveryCode,
  normalizeUsername,
  sanitizeUsernameInput,
} from '../utils/authCredentials'

export default function ForgotPassword() {
  const { resetPassword } = useAuth()
  const navigate = useNavigate()

  const [username, setUsername] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [replacementCode, setReplacementCode] = useState('')
  const [copied, setCopied] = useState(false)

  async function handleCopyReplacement() {
    if (!replacementCode) return
    try {
      await globalThis.navigator?.clipboard?.writeText(replacementCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      /* ignore clipboard unavailability */
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')

    const cleanUsername = normalizeUsername(username)
    const cleanCode = normalizeRecoveryCode(recoveryCode)
    if (!cleanUsername) {
      return setError('Enter a valid username (3 to 12 English letters and numbers).')
    }
    if (!cleanCode) {
      return setError('Enter your 8-character recovery code.')
    }
    if (!isValidPassword(newPassword)) {
      return setError('New password must be at least 6 characters and combine letters and numbers.')
    }
    if (newPassword !== confirmPassword) {
      return setError('Password confirmation does not match.')
    }

    setSubmitting(true)
    try {
      const outcome = await resetPassword({
        username: cleanUsername,
        recoveryCode: cleanCode,
        newPassword,
      })
      if (outcome?.recoveryCode) {
        setReplacementCode(outcome.recoveryCode)
      } else {
        navigate('/login', {
          replace: true,
          state: { notice: 'Your password has been reset. Sign in with your new password.' },
        })
      }
    } catch (err) {
      setError(err.message || 'Unable to reset your password.')
    } finally {
      setSubmitting(false)
    }
  }

  if (replacementCode) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-5 py-10 sm:px-8">
        <section className="w-full max-w-md rounded-3xl border border-emerald-200 bg-white p-6 shadow-soft sm:p-9">
          <div className="mb-4 flex items-center gap-3">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-emerald-100 text-emerald-700">
              <ShieldCheck size={24} />
            </span>
            <div>
              <h1 className="text-2xl font-black tracking-tight text-slate-950">Password Updated</h1>
              <p className="text-xs font-semibold text-emerald-700">Save your new recovery code</p>
            </div>
          </div>

          <p className="text-sm leading-6 text-slate-600">
            Your previous recovery code was used. Keep this new replacement recovery code somewhere safe for future password resets.
          </p>

          <div className="my-5 rounded-2xl border-2 border-dashed border-emerald-300 bg-emerald-50/70 p-4 text-center">
            <p className="text-[11px] font-bold uppercase tracking-widest text-emerald-700">
              New Recovery Code
            </p>
            <p
              data-testid="reset-replacement-code"
              className="mt-2 select-all font-mono text-2xl font-black tracking-[0.2em] text-slate-950"
            >
              {replacementCode}
            </p>
            <button
              type="button"
              onClick={handleCopyReplacement}
              className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-xl border border-emerald-300 bg-white px-4 text-xs font-bold text-emerald-800 hover:bg-emerald-50"
            >
              {copied ? <><Check size={14} /> Copied!</> : <><Copy size={14} /> Copy Code</>}
            </button>
          </div>

          <button
            type="button"
            onClick={() => navigate('/login', {
              replace: true,
              state: { notice: 'Your password has been reset. Sign in with your new password.' },
            })}
            className="min-h-12 w-full rounded-xl bg-sari-700 px-4 text-sm font-bold text-white hover:bg-sari-800"
          >
            Return to Sign In
          </button>
        </section>
      </main>
    )
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-5 py-10 sm:px-8">
      <section className="w-full max-w-md rounded-3xl border border-slate-100 bg-white p-6 shadow-soft sm:p-9">
        <Link to="/login" className="mb-6 inline-flex items-center gap-2 text-sm font-semibold text-slate-500 hover:text-sari-700">
          <ArrowLeft size={17} /> Back to sign in
        </Link>

        <div className="mb-6">
          <div className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-sari-50 text-sari-700">
            <KeyRound size={22} />
          </div>
          <h1 className="text-3xl font-black tracking-tight text-slate-950">
            Reset Password
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-500">
            Enter your username, your 8-character recovery code, and choose a new password.
          </p>
        </div>

        {error && (
          <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Username</span>
            <span className="relative block">
              <UserRound size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                id="reset-username"
                type="text"
                required
                maxLength={12}
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="username"
                value={username}
                disabled={submitting}
                onChange={(e) => setUsername(sanitizeUsernameInput(e.target.value))}
                placeholder="e.g. nanaynena1"
                className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-3 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
              />
            </span>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Recovery Code</span>
            <span className="relative block">
              <KeyRound size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                id="reset-recovery-code"
                type="text"
                required
                maxLength={12}
                autoCapitalize="characters"
                autoCorrect="off"
                value={recoveryCode}
                disabled={submitting}
                onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
                placeholder="XXXX-XXXX"
                className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-3 font-mono text-sm uppercase tracking-wider outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
              />
            </span>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">New Password</span>
            <span className="relative block">
              <Lock size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                id="reset-new-password"
                type={showNewPassword ? 'text' : 'password'}
                required
                maxLength={64}
                autoComplete="new-password"
                value={newPassword}
                disabled={submitting}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Letters + numbers (min 6 chars)"
                className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-12 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
              />
              <button
                type="button"
                aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowNewPassword((prev) => !prev)}
                className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                {showNewPassword ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </span>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700">Confirm New Password</span>
            <span className="relative block">
              <Lock size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                id="reset-confirm-password"
                type={showConfirmPassword ? 'text' : 'password'}
                required
                maxLength={64}
                autoComplete="new-password"
                value={confirmPassword}
                disabled={submitting}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your new password"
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
            className="min-h-12 w-full rounded-xl bg-sari-700 px-4 text-sm font-bold text-white hover:bg-sari-800 focus:outline-none focus:ring-4 focus:ring-sari-100 disabled:opacity-60"
          >
            {submitting ? 'Saving new password…' : 'Save New Password'}
          </button>
        </form>

        <p className="mt-7 text-center text-sm text-slate-500">
          <Link to="/login" className="font-bold text-sari-700">Return to sign in</Link>
        </p>
      </section>
    </main>
  )
}
