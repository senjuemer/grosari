import { useEffect, useState } from 'react'
import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
} from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { isValidEmail, isValidPassword, normalizeEmail } from '../utils/authCredentials'

export default function ForgotPassword() {
  const {
    sendForgotPasswordCode,
    verifyForgotPasswordCode,
    resetPasswordWithEmailCode,
  } = useAuth()
  const navigate = useNavigate()

  const [step, setStep] = useState(1) // 1: Email, 2: 6-digit Code, 3: New Password
  const [emailInput, setEmailInput] = useState('')
  const [codeInput, setCodeInput] = useState('')
  const [resetToken, setResetToken] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [resendTimer, setResendTimer] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (resendTimer <= 0) return undefined
    const timer = setInterval(() => {
      setResendTimer((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [resendTimer])

  async function handleSendCode(event) {
    event?.preventDefault?.()
    setError('')
    setStatusMessage('')
    const cleanEmail = normalizeEmail(emailInput)
    if (!cleanEmail || !isValidEmail(emailInput)) {
      return setError('Enter a valid email address.')
    }

    setSubmitting(true)
    try {
      const outcome = await sendForgotPasswordCode({
        email: cleanEmail,
        onStatusChange: (msg) => setStatusMessage(msg),
      })
      setEmailInput(cleanEmail)
      setResendTimer(Number(outcome?.cooldownSeconds || 60))
      setStep(2)
      setStatusMessage(`A 6-digit verification code was sent to ${cleanEmail}. Check your Gmail inbox (or spam folder).`)
    } catch (err) {
      if (err?.retryAfterSeconds) setResendTimer(Number(err.retryAfterSeconds))
      setStatusMessage('')
      setError(err?.message || 'Unable to send verification code.')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleVerifyCode(event) {
    event.preventDefault()
    setError('')
    setStatusMessage('')
    const cleanEmail = normalizeEmail(emailInput)
    const cleanCode = codeInput.trim()
    if (!cleanEmail) return setError('Enter a valid email address.')
    if (!/^\d{6}$/.test(cleanCode)) {
      return setError('Enter the 6-digit verification code from your email.')
    }

    setSubmitting(true)
    try {
      const outcome = await verifyForgotPasswordCode({
        email: cleanEmail,
        code: cleanCode,
        onStatusChange: (msg) => setStatusMessage(msg),
      })
      setResetToken(outcome.resetToken)
      setStep(3)
      setStatusMessage('Code verified! Enter and confirm your new password.')
    } catch (err) {
      setStatusMessage('')
      setError(err?.message || 'Invalid verification code.')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleResetPassword(event) {
    event.preventDefault()
    setError('')
    setStatusMessage('')
    const cleanEmail = normalizeEmail(emailInput)
    if (!cleanEmail || !resetToken) {
      setStep(1)
      return setError('Verification expired. Start again with your email address.')
    }
    if (!isValidPassword(newPassword)) {
      return setError('New password must be at least 6 characters and combine letters and numbers.')
    }
    if (newPassword !== confirmPassword) {
      return setError('Password confirmation does not match.')
    }

    setSubmitting(true)
    try {
      await resetPasswordWithEmailCode({
        email: cleanEmail,
        code: codeInput.trim(),
        resetToken,
        newPassword,
        onStatusChange: (msg) => setStatusMessage(msg),
      })
      navigate('/login', {
        replace: true,
        state: { notice: 'Your password has been reset. Sign in with your new password.' },
      })
    } catch (err) {
      setStatusMessage('')
      setError(err?.message || 'Unable to reset your password.')
    } finally {
      setSubmitting(false)
    }
  }

  function handleChangeEmail() {
    setStep(1)
    setCodeInput('')
    setResetToken('')
    setError('')
    setStatusMessage('')
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-5 py-10 sm:px-8">
      <section className="w-full max-w-md rounded-3xl border border-slate-100 bg-white p-5 shadow-soft sm:p-9">
        <Link to="/login" className="mb-6 inline-flex items-center gap-2 text-sm font-semibold text-slate-500 hover:text-sari-700">
          <ArrowLeft size={17} /> Back to sign in
        </Link>

        <div className="mb-6">
          <div className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-sari-50 text-sari-700">
            <KeyRound size={22} />
          </div>
          <p className="text-xs font-extrabold uppercase tracking-widest text-sari-700">
            Step {step} of 3
          </p>
          <h1 className="mt-1 text-3xl font-black tracking-tight text-slate-950">
            Reset Password
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-500">
            {step === 1 && 'Enter the email address registered on your account to receive a 6-digit verification code.'}
            {step === 2 && `Paste the 6-digit code sent to ${emailInput}. It expires in 10 minutes.`}
            {step === 3 && 'Choose a new password combining English letters and numbers.'}
          </p>
        </div>

        {error && (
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
          <form onSubmit={handleSendCode} className="space-y-4">
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Email Address</span>
              <span className="relative block">
                <Mail size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  id="reset-email"
                  type="email"
                  inputMode="email"
                  required
                  maxLength={254}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="email"
                  value={emailInput}
                  disabled={submitting}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="owner@example.com"
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-3 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
                />
              </span>
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="min-h-12 w-full rounded-xl bg-sari-700 px-4 text-sm font-bold text-white hover:bg-sari-800 focus:outline-none focus:ring-4 focus:ring-sari-100 disabled:opacity-60"
            >
              {submitting ? 'Sending code…' : 'Send Verification Code'}
            </button>
          </form>
        )}

        {step === 2 && (
          <form onSubmit={handleVerifyCode} className="space-y-4">
            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">6-Digit Verification Code</span>
              <input
                id="reset-code"
                type="text"
                inputMode="numeric"
                required
                maxLength={6}
                autoComplete="one-time-code"
                value={codeInput}
                disabled={submitting}
                onChange={(e) => setCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="min-h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-center font-mono text-lg font-black tracking-[0.35em] outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
              />
            </label>

            <button
              type="submit"
              disabled={submitting || codeInput.length !== 6}
              className="min-h-12 w-full rounded-xl bg-sari-700 px-4 text-sm font-bold text-white hover:bg-sari-800 focus:outline-none focus:ring-4 focus:ring-sari-100 disabled:opacity-60"
            >
              {submitting ? 'Verifying…' : 'Verify Code'}
            </button>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={submitting || resendTimer > 0}
                onClick={handleSendCode}
                className="min-h-10 rounded-lg border border-slate-200 px-3 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {resendTimer > 0 ? `Resend Code (${resendTimer}s)` : 'Resend Code'}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleChangeEmail}
                className="min-h-10 rounded-lg px-2 text-xs font-semibold text-sari-700 hover:bg-sari-50"
              >
                Change Email
              </button>
            </div>
          </form>
        )}

        {step === 3 && (
          <form onSubmit={handleResetPassword} className="space-y-4">
            <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
              <CheckCircle2 size={15} /> Verified {emailInput}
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
              {submitting ? 'Resetting password…' : 'Reset Password'}
            </button>
          </form>
        )}

        <p className="mt-7 text-center text-sm text-slate-500">
          <Link to="/login" className="font-bold text-sari-700">Return to sign in</Link>
        </p>
      </section>
    </main>
  )
}
