import { useEffect, useState } from 'react'
import { WifiOff } from 'lucide-react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import PinInput from '../components/auth/PinInput'
import PhilippineMobileInput from '../components/auth/PhilippineMobileInput'
import { isValidPhMobile, isValidPin, normalizePhMobile } from '../utils/phMobile'
import {
  formatCountdownMMSS,
  getActiveStoredPinLockout,
  getPinLockoutStatus,
  syncBackendPinLockout,
} from '../services/mobilePinAuth'

function toNationalDigits(normalizedMobile) {
  return String(normalizedMobile || '').replace(/^\+63/, '').slice(0, 10)
}

export default function Login() {
  const { user, loginWithPin } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()

  const [initialLockout] = useState(() => getActiveStoredPinLockout())
  const [mobileInput, setMobileInput] = useState(() =>
    initialLockout?.mobileNumber ? toNationalDigits(initialLockout.mobileNumber) : '',
  )
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [lockout, setLockout] = useState(() =>
    initialLockout
      ? {
          mobileNumber: initialLockout.mobileNumber,
          lockedUntil: initialLockout.lockedUntil,
          remainingMs: initialLockout.remainingMs,
        }
      : null,
  )

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false
  const normalizedMobile = isValidPhMobile(mobileInput) ? normalizePhMobile(mobileInput) : null
  const isLocked = Boolean(
    lockout?.lockedUntil
    && lockout.lockedUntil > Date.now()
    && (!normalizedMobile || lockout.mobileNumber === normalizedMobile),
  )

  useEffect(() => {
    if (!normalizedMobile) {
      return undefined
    }
    let active = true
    void (async () => {
      const localStatus = await getPinLockoutStatus({ mobileNumber: normalizedMobile })
      if (!active) return
      if (localStatus.locked) {
        setLockout({
          mobileNumber: normalizedMobile,
          lockedUntil: localStatus.lockedUntil,
          remainingMs: localStatus.remainingMs,
        })
        return
      }
      const serverStatus = await syncBackendPinLockout({ mobileNumber: normalizedMobile })
      if (!active) return
      if (serverStatus?.locked) {
        setLockout({
          mobileNumber: normalizedMobile,
          lockedUntil: serverStatus.lockedUntil,
          remainingMs: serverStatus.remainingMs,
        })
      } else {
        setLockout(null)
      }
    })()
    return () => {
      active = false
    }
  }, [normalizedMobile])

  useEffect(() => {
    if (!lockout?.lockedUntil) return undefined

    const tick = () => {
      const remainingMs = lockout.lockedUntil - Date.now()
      if (remainingMs <= 0) {
        const unlockedMobile = lockout.mobileNumber
        setLockout(null)
        setError('')
        if (unlockedMobile) {
          void getPinLockoutStatus({ mobileNumber: unlockedMobile }).catch(() => {})
        }
        return
      }
      setLockout((prev) =>
        prev && prev.lockedUntil === lockout.lockedUntil
          ? { ...prev, remainingMs }
          : prev,
      )
    }

    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [lockout?.lockedUntil, lockout?.mobileNumber])

  if (user) {
    const destination = user.needsStoreSelection
      ? '/stores'
      : user.needsOnboarding
        ? '/onboarding'
        : (location.state?.from || '/pos')
    return (
      <Navigate
        to={destination}
        replace
      />
    )
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (isLocked) return
    setError('')
    setSubmitting(true)
    try {
      if (!isValidPhMobile(mobileInput)) {
        throw new Error('Enter a valid Philippine mobile number.')
      }
      if (!isValidPin(pin)) {
        throw new Error('Enter your 6-digit PIN.')
      }
      const targetMobile = normalizePhMobile(mobileInput)
      const signedInUser = await loginWithPin({ mobileNumber: targetMobile, pin })
      setLockout(null)
      const destination = signedInUser.needsStoreSelection
        ? '/stores'
        : signedInUser.needsOnboarding
          ? '/onboarding'
          : (location.state?.from || '/dashboard')
      navigate(
        destination,
        { replace: true },
      )
    } catch (requestError) {
      if (requestError?.locked && requestError?.lockedUntil) {
        const targetMobile = normalizedMobile || normalizePhMobile(mobileInput)
        setPin('')
        setError('')
        setLockout({
          mobileNumber: targetMobile,
          lockedUntil: requestError.lockedUntil,
          remainingMs: Math.max(0, requestError.lockedUntil - Date.now()),
        })
      } else {
        setError(requestError.message)
      }
    } finally {
      setSubmitting(false)
    }
  }

  const countdownText = isLocked ? formatCountdownMMSS(lockout.remainingMs) : '00:00'

  return (
    <main className="grid min-h-dvh bg-white lg:grid-cols-[minmax(0,1.1fr)_minmax(420px,0.9fr)]">
      <aside className="relative hidden min-h-dvh flex-col justify-between overflow-hidden bg-gradient-to-br from-emerald-950 via-sari-800 to-emerald-600 p-12 text-white lg:flex xl:p-16">
        <div className="absolute -right-36 -top-32 h-[32rem] w-[32rem] rounded-full border border-white/10" />
        <div className="absolute -bottom-48 -left-36 h-[36rem] w-[36rem] rounded-full border border-white/10" />
        <Link to="/login" className="relative inline-flex max-w-full">
          <img
            src="/grosari-logo.png"
            alt="Grosari POS — Sari-Sari Store & Grocery POS System"
            className="h-auto w-[min(100%,32rem)] object-contain"
          />
        </Link>
        <div className="relative max-w-xl">
          <p className="mb-5 text-xs font-extrabold uppercase tracking-[0.2em] text-emerald-200">
            Your store, in sync
          </p>
          <h1 className="text-5xl font-black leading-tight xl:text-6xl">
            A simpler way to run your negosyo.
          </h1>
          <p className="mt-6 max-w-lg text-lg leading-8 text-emerald-50/85">
            Fast daily unlock with your mobile number and 6-digit PIN — works even when store Wi-Fi drops.
          </p>
        </div>
        <p className="relative text-xs text-emerald-100/70">Secure access for your store team</p>
      </aside>

      <section className="flex min-h-dvh items-center justify-center px-5 py-6 sm:px-10 sm:py-10">
        <div className="w-full max-w-md">
          <div className="mb-5 flex justify-center lg:hidden">
            <img
              src="/grosari-logo.png"
              alt="Grosari POS — Sari-Sari Store & Grocery POS System"
              className="h-auto w-[min(100%,16rem)] object-contain"
            />
          </div>

          <div className="mb-5 lg:mb-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-3xl font-black tracking-tight text-slate-950">Welcome back</h2>
              {isOffline && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800">
                  <WifiOff size={12} /> Offline PIN Mode
                </span>
              )}
            </div>
            <p className="mt-2 text-sm text-slate-500">Sign in with your mobile number and 6-digit PIN.</p>
          </div>

          {location.state?.notice && (
            <div role="status" className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              {location.state.notice}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4 sm:space-y-5">
            {isLocked ? (
              <div
                role="alert"
                data-testid="pin-lockout-alert"
                className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900"
              >
                Too many failed PIN attempts. Try again in{' '}
                <span data-testid="pin-lockout-countdown" className="font-mono font-black">
                  {countdownText}
                </span>
                .
              </div>
            ) : error ? (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
                {error}
              </div>
            ) : null}

            <PhilippineMobileInput
              id="login-mobile"
              value={mobileInput}
              onChange={(nextValue) => {
                setMobileInput(nextValue)
                setError('')
              }}
            />

            <PinInput
              id="login-pin"
              name="pin"
              label="Enter your PIN"
              value={pin}
              onChange={setPin}
              disabled={submitting || isLocked}
            />

            <button
              type="submit"
              disabled={submitting || isLocked}
              className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sari-700 px-4 text-sm font-bold text-white shadow-sm transition hover:bg-sari-800 focus:outline-none focus:ring-4 focus:ring-sari-100 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLocked ? `Locked (${countdownText})` : submitting ? 'Signing in…' : 'Sign In'}
            </button>
          </form>

          <div className="mt-4 text-center sm:mt-5">
            <Link to="/forgot-pin" className="inline-flex min-h-11 items-center justify-center px-2 text-sm font-semibold text-sari-700 hover:text-sari-800">
              Forgot PIN? Verify with a one-time code
            </Link>
          </div>

          <p className="mt-4 text-center text-sm text-slate-500 sm:mt-5">
            New to Grosari POS?{' '}
            <Link to="/signup" className="inline-flex min-h-11 items-center justify-center px-1 font-bold text-sari-700 hover:text-sari-800">
              Create your store account
            </Link>
          </p>
        </div>
      </section>
    </main>
  )
}
