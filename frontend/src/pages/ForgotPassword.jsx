import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  HelpCircle,
  KeyRound,
  Lock,
  ShieldCheck,
  UserRound,
} from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { formatCountdownMMSS } from '../services/mobilePinAuth'
import {
  isValidPassword,
  isValidSecurityAnswer,
  isValidUsername,
  normalizeSecurityAnswer,
  normalizeUsername,
  sanitizeUsernameInput,
} from '../utils/authCredentials'

export default function ForgotPassword() {
  const {
    fetchForgotPasswordQuestion,
    verifyForgotPasswordAnswer,
    resetPasswordWithSecurityAnswer,
  } = useAuth()
  const navigate = useNavigate()

  const [step, setStep] = useState(1) // 1: Username, 2: Security Question & Answer, 3: New Password
  const [usernameInput, setUsernameInput] = useState('')
  const [securityQuestion, setSecurityQuestion] = useState('')
  const [securityAnswer, setSecurityAnswer] = useState('')
  const [showAnswer, setShowAnswer] = useState(false)
  const [resetToken, setResetToken] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [lockedUntil, setLockedUntil] = useState(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [submitting, setSubmitting] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [error, setError] = useState('')

  const lockoutRemainingMs = lockedUntil ? Math.max(0, lockedUntil - nowMs) : 0
  const isLocked = lockoutRemainingMs > 0

  useEffect(() => {
    if (!lockedUntil) return undefined
    const timer = setInterval(() => {
      const current = Date.now()
      setNowMs(current)
      if (current >= lockedUntil) {
        setLockedUntil(null)
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [lockedUntil])

  async function handleFindAccount(event) {
    event?.preventDefault?.()
    setError('')
    setStatusMessage('')
    const cleanUsername = normalizeUsername(usernameInput)
    if (!cleanUsername || !isValidUsername(usernameInput)) {
      return setError('Enter your valid 3–12 character username.')
    }

    setSubmitting(true)
    try {
      const outcome = await fetchForgotPasswordQuestion({
        username: cleanUsername,
        onStatusChange: (msg) => setStatusMessage(msg),
      })
      setUsernameInput(outcome.username || cleanUsername)
      setSecurityQuestion(outcome.securityQuestion || '')
      setLockedUntil(null)
      setStep(2)
      setStatusMessage('')
    } catch (err) {
      if (err?.lockedUntil) {
        setLockedUntil(Number(err.lockedUntil))
        setNowMs(Date.now())
      }
      setStatusMessage('')
      setError(err?.message || 'Unable to find your account.')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleVerifyAnswer(event) {
    event.preventDefault()
    if (isLocked) return
    setError('')
    setStatusMessage('')
    const cleanUsername = normalizeUsername(usernameInput)
    const cleanAnswer = normalizeSecurityAnswer(securityAnswer)
    if (!cleanUsername || !isValidUsername(cleanUsername)) {
      setStep(1)
      return setError('Enter your username first.')
    }
    if (!isValidSecurityAnswer(cleanAnswer)) {
      return setError('Enter your security answer.')
    }

    setSubmitting(true)
    try {
      const outcome = await verifyForgotPasswordAnswer({
        username: cleanUsername,
        securityAnswer: cleanAnswer,
        onStatusChange: (msg) => setStatusMessage(msg),
      })
      setResetToken(outcome.resetToken)
      setLockedUntil(null)
      setStep(3)
      setStatusMessage('Identity verified! Enter and confirm your new password.')
    } catch (err) {
      if (err?.lockedUntil) {
        setLockedUntil(Number(err.lockedUntil))
        setNowMs(Date.now())
      }
      setStatusMessage('')
      setError(err?.message || 'Incorrect security answer.')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleResetPassword(event) {
    event.preventDefault()
    setError('')
    setStatusMessage('')
    const cleanUsername = normalizeUsername(usernameInput)
    if (!cleanUsername || !resetToken) {
      setStep(1)
      return setError('Verification expired. Start again with your username.')
    }
    if (!isValidPassword(newPassword)) {
      return setError('New password must be at least 6 characters and combine letters and numbers.')
    }
    if (newPassword !== confirmPassword) {
      return setError('Password confirmation does not match.')
    }

    setSubmitting(true)
    try {
      await resetPasswordWithSecurityAnswer({
        username: cleanUsername,
        resetToken,
        securityAnswer: normalizeSecurityAnswer(securityAnswer),
        newPassword,
        onStatusChange: (msg) => setStatusMessage(msg),
      })
      navigate('/login', {
        replace: true,
        state: { notice: 'Your password has been updated. Sign in with your new password.' },
      })
    } catch (err) {
      setStatusMessage('')
      setError(err?.message || 'Unable to save your new password.')
    } finally {
      setSubmitting(false)
    }
  }

  function handleChangeUsername() {
    setStep(1)
    setSecurityQuestion('')
    setSecurityAnswer('')
    setResetToken('')
    setLockedUntil(null)
    setError('')
    setStatusMessage('')
  }

  const resetSteps = [
    { id: 1, label: '1. Username' },
    { id: 2, label: '2. Security Question' },
    { id: 3, label: '3. New Password' },
  ]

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
          Account Recovery
        </span>
      </header>

      <div className="flex flex-1 items-center justify-center px-4 py-6 sm:px-8 sm:py-10">
        <section className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-5 shadow-soft sm:p-8">
          <Link to="/login" className="mb-5 inline-flex items-center gap-2 text-sm font-semibold text-slate-500 hover:text-sari-700">
            <ArrowLeft size={17} /> Back to sign in
          </Link>

          <div className="mb-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="grid h-11 w-11 place-items-center rounded-2xl border border-amber-300 bg-amber-50 text-amber-900">
                <KeyRound size={20} />
              </div>
              <p className="inline-block rounded-full border border-amber-300 bg-amber-100 px-3 py-1 text-[11px] font-extrabold uppercase tracking-widest text-amber-950">
                Step {step} of 3
              </p>
            </div>
            <h1 className="text-2xl font-black tracking-tight text-slate-950 sm:text-3xl">
              Reset Password
            </h1>
            <p className="mt-1.5 text-sm leading-6 text-slate-500">
              {step === 1 && 'Enter your username to view your password recovery question.'}
              {step === 2 && `Answer the security question for @${usernameInput} to verify your identity.`}
              {step === 3 && 'Create a new password combining English letters and numbers.'}
            </p>
          </div>

          {/* 3-Node Horizontal Visual Stepper */}
          <ol aria-label="Reset progress" className="mb-6 grid grid-cols-3 gap-2 rounded-2xl border border-slate-200 bg-slate-50/70 p-2.5">
            {resetSteps.map((node) => {
              const completed = step > node.id
              const active = step === node.id
              return (
                <li
                  key={node.id}
                  aria-current={active ? 'step' : undefined}
                  className="flex flex-col items-center text-center"
                >
                  <div className="flex w-full items-center justify-center gap-1">
                    <span
                      className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-black transition ${
                        completed
                          ? 'bg-sari-700 text-white'
                          : active
                            ? 'border border-amber-400 bg-amber-400 text-slate-950 shadow-sm'
                            : 'border border-slate-200 bg-white text-slate-400'
                      }`}
                    >
                      {completed ? <CheckCircle2 size={14} /> : node.id}
                    </span>
                  </div>
                  <span
                    className={`mt-1.5 text-[10px] font-bold leading-tight ${
                      completed
                        ? 'text-sari-700'
                        : active
                          ? 'text-slate-950'
                          : 'text-slate-400'
                    }`}
                  >
                    {node.label}
                  </span>
                </li>
              )
            })}
          </ol>

        {isLocked && (
          <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900">
            <span className="flex items-center gap-2">
              <Clock size={16} /> Too many failed attempts. Try again later.
            </span>
            <span className="font-mono font-black">{formatCountdownMMSS(lockoutRemainingMs)}</span>
          </div>
        )}

        {error && !isLocked && (
          <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
            {error}
          </div>
        )}
        {statusMessage && !error && (
          <div role="status" className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
            {statusMessage}
          </div>
        )}

        {step === 1 && (
          <form onSubmit={handleFindAccount} className="space-y-4">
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
                  spellCheck={false}
                  autoComplete="username"
                  value={usernameInput}
                  disabled={submitting}
                  onChange={(e) => setUsernameInput(sanitizeUsernameInput(e.target.value))}
                  placeholder="e.g. nanaynena1"
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-3 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
                />
              </span>
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="min-h-12 w-full rounded-xl bg-sari-700 px-4 text-sm font-bold text-white hover:bg-sari-800 focus:outline-none focus:ring-4 focus:ring-sari-100 disabled:opacity-60"
            >
              {submitting ? 'Checking account…' : 'Continue'}
            </button>
          </form>
        )}

        {step === 2 && (
          <form onSubmit={handleVerifyAnswer} className="space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
              <p className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-slate-500">
                <HelpCircle size={14} className="text-sari-700" /> Security Question
              </p>
              <p className="mt-1.5 text-sm font-bold text-slate-900">{securityQuestion}</p>
            </div>

            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Security Answer</span>
              <span className="relative block">
                <ShieldCheck size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  id="reset-security-answer"
                  type={showAnswer ? 'text' : 'password'}
                  required
                  maxLength={200}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="off"
                  value={securityAnswer}
                  disabled={submitting || isLocked}
                  onChange={(e) => setSecurityAnswer(e.target.value)}
                  placeholder="Enter your answer"
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-12 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
                />
                <button
                  type="button"
                  aria-label={showAnswer ? 'Hide security answer' : 'Show security answer'}
                  onClick={() => setShowAnswer((prev) => !prev)}
                  className="absolute right-2 top-1/2 grid h-9 w-9 -translate-y-1/2 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  {showAnswer ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
              </span>
            </label>

            <button
              type="submit"
              disabled={submitting || isLocked}
              className="min-h-12 w-full rounded-xl bg-sari-700 px-4 text-sm font-bold text-white hover:bg-sari-800 focus:outline-none focus:ring-4 focus:ring-sari-100 disabled:opacity-60"
            >
              {submitting ? 'Verifying…' : 'Verify Answer'}
            </button>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={handleChangeUsername}
                className="min-h-10 rounded-lg px-2 text-xs font-semibold text-sari-700 hover:bg-sari-50"
              >
                Change Username
              </button>
            </div>
          </form>
        )}

        {step === 3 && (
          <form onSubmit={handleResetPassword} className="space-y-4">
            <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
              <CheckCircle2 size={15} /> Verified @{usernameInput}
            </div>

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
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-12 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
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

            <button
              type="submit"
              disabled={submitting}
              className="min-h-12 w-full rounded-xl bg-sari-700 px-4 text-sm font-bold text-white hover:bg-sari-800 focus:outline-none focus:ring-4 focus:ring-sari-100 disabled:opacity-60"
            >
              {submitting ? 'Saving password…' : 'Save New Password'}
            </button>
          </form>
        )}

        <p className="mt-7 text-center text-sm text-slate-500">
          <Link to="/login" className="font-bold text-sari-700">Return to sign in</Link>
        </p>
        </section>
      </div>
    </main>
  )
}
