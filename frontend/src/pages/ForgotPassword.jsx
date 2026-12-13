import { useEffect, useState } from 'react'
import { ArrowLeft, CheckCircle2, KeyRound } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import PinInput from '../components/auth/PinInput'
import PhilippineMobileInput from '../components/auth/PhilippineMobileInput'
import { sendOtpCode, verifyOtpCode } from '../services/mobilePinAuth'
import { isValidPin, normalizePhMobile } from '../utils/phMobile'

export default function ForgotPassword() {
  const { resetPin } = useAuth()
  const navigate = useNavigate()

  const [mobileInput, setMobileInput] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [otpSent, setOtpSent] = useState(false)
  const [resendTimer, setResendTimer] = useState(0)
  const [devOtpHint, setDevOtpHint] = useState('')
  const [verificationToken, setVerificationToken] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')

  const [error, setError] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (resendTimer <= 0) return undefined
    const timer = setInterval(() => {
      setResendTimer((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [resendTimer])

  async function handleSendOtp() {
    setError('')
    setStatusMessage('')
    const normalized = normalizePhMobile(mobileInput)
    if (!normalized) {
      setError('Enter a valid Philippine mobile number (+639XXXXXXXXX).')
      return
    }
    setSubmitting(true)
    try {
      const res = await sendOtpCode({ mobileNumber: normalized, purpose: 'reset_pin' })
      setOtpSent(true)
      setResendTimer(Number(res.cooldownSeconds || 60))
      setVerificationToken('')
      setDevOtpHint(res.devOtp ? String(res.devOtp) : '')
      setStatusMessage(res.provider === 'dev_echo'
        ? `Development-only code generated for ${normalized}. No SMS was sent.`
        : `Verification code sent to ${normalized}.`)
    } catch (err) {
      setError(err.message || 'Unable to send verification code.')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleVerifyOtp() {
    setError('')
    setStatusMessage('')
    const normalized = normalizePhMobile(mobileInput)
    if (!normalized) {
      setError('Enter a valid Philippine mobile number (+639XXXXXXXXX).')
      return
    }
    if (!/^\d{6}$/.test(otpCode.trim())) {
      setError('Enter the 6-digit verification code.')
      return
    }
    setSubmitting(true)
    try {
      const res = await verifyOtpCode({
        mobileNumber: normalized,
        code: otpCode.trim(),
        purpose: 'reset_pin',
      })
      if (!res.verificationToken) {
        throw new Error('The verification service did not return a signed confirmation. Request a new code.')
      }
      setVerificationToken(res.verificationToken)
      setStatusMessage('Code verified! Enter and confirm your new 6-digit PIN.')
    } catch (err) {
      setError(err.message || 'Verification code did not match.')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleResetPinSubmit(event) {
    event.preventDefault()
    setError('')
    if (!verificationToken) {
      setError('Verify your 6-digit One-Time Code first.')
      return
    }
    if (!isValidPin(newPin)) {
      setError('New PIN must be exactly 6 numeric digits.')
      return
    }
    if (newPin !== confirmPin) {
      setError('PIN confirmation does not match.')
      return
    }
    setSubmitting(true)
    try {
      await resetPin({
        mobileNumber: mobileInput,
        verificationToken,
        newPin,
      })
      navigate('/login', {
        replace: true,
        state: { notice: 'Your 6-digit PIN has been reset. Sign in with your new PIN.' },
      })
    } catch (err) {
      setError(err.message || 'Unable to reset your 6-digit PIN.')
    } finally {
      setSubmitting(false)
    }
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
            Reset 6-Digit PIN
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-500">
            Verify the mobile number for an existing account with a one-time code, then set a new 6-digit PIN on this device.
          </p>
        </div>

        {error && (
          <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
            {error}
          </div>
        )}
        {statusMessage && (
          <div role="status" className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
            {statusMessage}
          </div>
        )}

        <form onSubmit={handleResetPinSubmit} className="space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="min-w-0 flex-1">
                <PhilippineMobileInput
                  id="reset-mobile"
                  label="Registered Mobile Number"
                  value={mobileInput}
                  disabled={submitting}
                  onChange={(value) => {
                    setMobileInput(value)
                    setVerificationToken('')
                    setOtpSent(false)
                    setOtpCode('')
                    setDevOtpHint('')
                    setResendTimer(0)
                  }}
                />
              </div>
              <button
                type="button"
                disabled={submitting || resendTimer > 0}
                onClick={handleSendOtp}
                className="min-h-12 w-full shrink-0 rounded-xl border border-sari-200 bg-sari-50 px-3.5 text-xs font-bold text-sari-800 hover:bg-sari-100 disabled:opacity-60 sm:w-auto"
              >
                {resendTimer > 0 ? `Resend (${resendTimer}s)` : otpSent ? 'Resend OTP' : 'Send OTP'}
              </button>
            </div>

            {otpSent && !verificationToken && (
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
                <label htmlFor="reset-otp" className="block text-sm font-semibold text-slate-700">
                  6-Digit One-Time Verification Code
                </label>
                <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                  <input
                    id="reset-otp"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Enter 6-digit OTP"
                    className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-center text-base font-black tracking-[0.35em] outline-none focus:border-sari-600"
                  />
                  <button
                    type="button"
                    disabled={submitting || otpCode.length !== 6}
                    onClick={handleVerifyOtp}
                    className="min-h-11 rounded-xl bg-slate-900 px-4 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    Verify
                  </button>
                </div>
                {devOtpHint && (
                  <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                    Development-only code (no SMS sent): <span className="font-mono">{devOtpHint}</span>
                  </p>
                )}
              </div>
            )}

            {verificationToken && (
              <>
                <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
                  <CheckCircle2 size={15} /> OTP verified for {normalizePhMobile(mobileInput)}
                </div>
                <PinInput id="reset-new-pin" name="new-pin" label="New 6-Digit PIN" value={newPin} onChange={setNewPin} />
                <PinInput id="reset-confirm-pin" name="confirm-pin" label="Confirm New 6-Digit PIN" value={confirmPin} onChange={setConfirmPin} />
                <button
                  type="submit"
                  disabled={submitting}
                  className="min-h-12 w-full rounded-xl bg-sari-700 px-4 text-sm font-bold text-white hover:bg-sari-800 focus:outline-none focus:ring-4 focus:ring-sari-100 disabled:opacity-60"
                >
                  {submitting ? 'Saving new PIN…' : 'Save New 6-Digit PIN'}
                </button>
              </>
            )}
        </form>

        <p className="mt-7 text-center text-sm text-slate-500">
          <Link to="/login" className="font-bold text-sari-700">Return to sign in</Link>
        </p>
      </section>
    </main>
  )
}
