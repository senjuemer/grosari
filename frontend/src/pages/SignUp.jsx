import { useEffect, useState } from 'react'
import { Camera, CheckCircle2, Store, UserRound, X } from 'lucide-react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import PinInput from '../components/auth/PinInput'
import PhilippineMobileInput from '../components/auth/PhilippineMobileInput'
import { sendOtpCode, verifyOtpCode } from '../services/mobilePinAuth'
import { fileToDataUrl, uploadUserAvatar, validateAvatarFile } from '../services/avatarStorage'
import { isValidPhMobile, isValidPin, normalizePhMobile } from '../utils/phMobile'
import { normalizeNamePart } from '../utils/name'

export default function SignUp() {
  const { user, registerWithMobilePin } = useAuth()
  const navigate = useNavigate()

  const [storeName, setStoreName] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [mobileInput, setMobileInput] = useState('')
  const [otpCode, setOtpCode] = useState('')
  const [otpSent, setOtpSent] = useState(false)
  const [resendTimer, setResendTimer] = useState(0)
  const [devOtpHint, setDevOtpHint] = useState('')
  const [verificationToken, setVerificationToken] = useState('')
  const [pin, setPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [avatarFile, setAvatarFile] = useState(null)
  const [avatarPreview, setAvatarPreview] = useState('')
  const [sendingOtp, setSendingOtp] = useState(false)
  const [verifyingOtp, setVerifyingOtp] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [statusMessage, setStatusMessage] = useState('')

  useEffect(() => {
    if (resendTimer <= 0) return undefined
    const timer = setInterval(() => {
      setResendTimer((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [resendTimer])

  if (user) return <Navigate to={user.needsStoreSelection ? '/stores' : user.needsOnboarding ? '/onboarding' : '/dashboard'} replace />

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

  async function handleSendOtp() {
    setError('')
    setStatusMessage('')
    const normalized = normalizePhMobile(mobileInput)
    if (!normalized) {
      setError('Enter a valid Philippine mobile number.')
      return
    }
    setSendingOtp(true)
    try {
      const res = await sendOtpCode({ mobileNumber: normalized, purpose: 'signup' })
      setOtpSent(true)
      setResendTimer(Number(res.cooldownSeconds || 60))
      setVerificationToken('')
      if (res.devOtp) {
        setDevOtpHint(String(res.devOtp))
      } else {
        setDevOtpHint('')
      }
      setStatusMessage(res.provider === 'dev_echo'
        ? `Development-only code generated for ${normalized}. No SMS was sent.`
        : `Verification code sent to ${normalized}.`)
    } catch (err) {
      setError(err.message || 'Unable to send OTP right now.')
    } finally {
      setSendingOtp(false)
    }
  }

  async function handleVerifyOtp() {
    setError('')
    setStatusMessage('')
    const normalized = normalizePhMobile(mobileInput)
    if (!normalized) {
      setError('Enter a valid Philippine mobile number.')
      return
    }
    if (!/^\d{6}$/.test(otpCode.trim())) {
      setError('Enter the 6-digit One-Time Verification Code.')
      return
    }
    setVerifyingOtp(true)
    try {
      const res = await verifyOtpCode({
        mobileNumber: normalized,
        code: otpCode.trim(),
        purpose: 'signup',
      })
      if (!res.verificationToken) {
        throw new Error('The verification service did not return a signed confirmation. Request a new code.')
      }
      setVerificationToken(res.verificationToken)
      setStatusMessage('Mobile number verified. Choose your 6-digit PIN below.')
    } catch (err) {
      setError(err.message || 'Invalid verification code.')
    } finally {
      setVerifyingOtp(false)
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    if (!storeName.trim()) {
      setError('Store name is required.')
      return
    }
    if (!normalizeNamePart(firstName) || !normalizeNamePart(lastName)) {
      setError('Owner first and last names are required.')
      return
    }
    if (!isValidPhMobile(mobileInput)) {
      setError('Enter a valid Philippine mobile number.')
      return
    }
    if (!verificationToken && !/^\d{6}$/.test(otpCode.trim())) {
      setError('Enter and verify your 6-digit OTP code first.')
      return
    }
    if (!isValidPin(pin)) {
      setError('PIN must be exactly 6 numeric digits.')
      return
    }
    if (pin !== confirmPin) {
      setError('6-digit PIN confirmation does not match.')
      return
    }

    setSubmitting(true)
    try {
      const created = await registerWithMobilePin({
        storeName: storeName.trim(),
        firstName,
        lastName,
        mobileNumber: normalizePhMobile(mobileInput),
        otpCode: otpCode.trim(),
        verificationToken,
        pin,
      })

      if (avatarFile && created?.id && created?.storeId) {
        await uploadUserAvatar({ user: created, file: avatarFile }).catch(() => {})
      }

      navigate(created?.storeId ? '/dashboard' : '/onboarding', { replace: true })
    } catch (err) {
      setError(err.message || 'Unable to create store account.')
    } finally {
      setSubmitting(false)
    }
  }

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
            Verify your Philippine mobile number once with a 6-digit OTP, then sign in daily using only your mobile number and 6-digit PIN.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
              {error}
            </div>
          )}
          {statusMessage && (
            <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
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
            <label className="block">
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
          </div>

          {/* Mobile Number + OTP Request */}
          <div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="min-w-0 flex-1">
                <PhilippineMobileInput
                  id="signup-mobile"
                  value={mobileInput}
                  onChange={(value) => {
                    setMobileInput(value)
                    setVerificationToken('')
                    setOtpCode('')
                    setOtpSent(false)
                    setDevOtpHint('')
                    setResendTimer(0)
                  }}
                />
              </div>
              <button
                type="button"
                disabled={sendingOtp || resendTimer > 0}
                onClick={handleSendOtp}
                className="min-h-12 w-full shrink-0 rounded-xl border border-sari-200 bg-sari-50 px-3.5 text-xs font-bold text-sari-800 hover:bg-sari-100 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
              >
                {sendingOtp
                  ? 'Sending…'
                  : resendTimer > 0
                    ? `Resend (${resendTimer}s)`
                    : otpSent
                      ? 'Resend OTP'
                      : 'Send OTP'}
              </button>
            </div>
          </div>

          {/* 6-Digit OTP Input */}
          {(otpSent || verificationToken) && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="signup-otp" className="text-sm font-semibold text-slate-700">
                  6-Digit One-Time Verification Code
                </label>
                {verificationToken && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                    <CheckCircle2 size={12} /> Verified
                  </span>
                )}
              </div>
              <div className="mt-2 flex gap-2">
                <input
                  id="signup-otp"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="Enter 6-digit OTP"
                  className="min-h-11 flex-1 rounded-xl border border-slate-200 bg-white px-3.5 text-center text-base font-black tracking-[0.35em] outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100"
                />
                {!verificationToken && (
                  <button
                    type="button"
                    disabled={verifyingOtp || otpCode.length !== 6}
                    onClick={handleVerifyOtp}
                    className="min-h-11 rounded-xl bg-slate-900 px-4 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {verifyingOtp ? 'Verifying…' : 'Verify Code'}
                  </button>
                )}
              </div>
              {devOtpHint && (
                <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                  Development-only code (no SMS sent): <span className="font-mono">{devOtpHint}</span>
                </p>
              )}
            </div>
          )}

          {/* Create & Confirm 6-Digit PIN */}
          <PinInput
            id="signup-pin"
            name="pin"
            label="Enter your PIN"
            value={pin}
            onChange={setPin}
          />
          <PinInput
            id="signup-confirm-pin"
            name="confirm-pin"
            label="Confirm your PIN"
            value={confirmPin}
            onChange={setConfirmPin}
          />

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
