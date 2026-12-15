import { useEffect, useState } from 'react'
import { Eye, EyeOff, Lock, UserRound, WifiOff } from 'lucide-react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { isValidUsername, normalizeUsername, sanitizeUsernameInput } from '../utils/authCredentials'
import {
  formatCountdownMMSS,
  getActiveStoredLoginLockout,
  getLoginLockoutStatus,
  syncBackendLoginLockout,
} from '../services/mobilePinAuth'

export default function Login() {
  const { user, loginWithPassword } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()

  const [initialLockout] = useState(() => getActiveStoredLoginLockout())
  const [usernameInput, setUsernameInput] = useState(() => initialLockout?.username || '')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [lockout, setLockout] = useState(() =>
    initialLockout
      ? {
          username: initialLockout.username,
          lockedUntil: initialLockout.lockedUntil,
          remainingMs: initialLockout.remainingMs,
        }
      : null,
  )

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false
  const normalizedUsername = isValidUsername(usernameInput) ? normalizeUsername(usernameInput) : null
  const isLocked = Boolean(
    lockout?.lockedUntil
    && lockout.lockedUntil > Date.now()
    && (!normalizedUsername || lockout.username === normalizedUsername),
  )

  useEffect(() => {
    if (!normalizedUsername) {
      return undefined
    }
    let active = true
    void (async () => {
      const localStatus = await getLoginLockoutStatus({ username: normalizedUsername })
      if (!active) return
      if (localStatus.locked) {
        setLockout({
          username: normalizedUsername,
          lockedUntil: localStatus.lockedUntil,
          remainingMs: localStatus.remainingMs,
        })
        return
      }
      const serverStatus = await syncBackendLoginLockout({ username: normalizedUsername })
      if (!active) return
      if (serverStatus?.locked) {
        setLockout({
          username: normalizedUsername,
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
  }, [normalizedUsername])

  useEffect(() => {
    if (!lockout?.lockedUntil) return undefined

    const tick = () => {
      const remainingMs = lockout.lockedUntil - Date.now()
      if (remainingMs <= 0) {
        const unlockedUsername = lockout.username
        setLockout(null)
        setError('')
        if (unlockedUsername) {
          void getLoginLockoutStatus({ username: unlockedUsername }).catch(() => {})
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
  }, [lockout?.lockedUntil, lockout?.username])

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
    setStatusMessage('')
    setSubmitting(true)
    try {
      const targetUsername = normalizeUsername(usernameInput)
      if (!targetUsername) {
        throw new Error('Enter a valid username (3 to 12 English letters and numbers).')
      }
      if (!password) {
        throw new Error('Enter your password.')
      }
      const signedInUser = await loginWithPassword({
        username: targetUsername,
        password,
        onStatusChange: (msg) => setStatusMessage(msg),
      })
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
      setStatusMessage('')
      if (requestError?.locked && requestError?.lockedUntil) {
        const targetUsername = normalizedUsername || normalizeUsername(usernameInput)
        setPassword('')
        setError('')
        setLockout({
          username: targetUsername,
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
          <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-amber-300/40 bg-amber-400/15 px-3 py-1 text-xs font-extrabold uppercase tracking-[0.18em] text-amber-300">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-300" aria-hidden="true" />
            Sari-Sari Store &amp; Grocery POS
          </p>
          <h1 className="text-5xl font-black leading-tight xl:text-6xl">
            A simpler way to run your negosyo.
          </h1>
          <p className="mt-6 max-w-lg text-lg leading-8 text-emerald-50/85">
            Fast daily sign-in with your store username and password — works even when store Wi-Fi drops.
          </p>
        </div>
        <p className="relative text-xs text-emerald-100/70">Secure access for your store team</p>
      </aside>

      <section className="flex min-h-dvh flex-col bg-slate-50 md:bg-white lg:justify-center">
        {/* Compact Emerald Mobile Header */}
        <header className="flex items-center justify-between bg-gradient-to-r from-emerald-800 via-sari-700 to-emerald-700 px-4 py-3.5 text-white shadow-sm md:hidden">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center overflow-hidden rounded-xl bg-white p-1 shadow-sm">
              <img src="/icons/grosari-icon-192-v2.png" alt="Grosari POS" className="h-full w-full object-contain" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-black leading-tight">Grosari POS</p>
              <p className="truncate text-[10px] font-semibold text-emerald-100">Sari-Sari &amp; Grocery</p>
            </div>
          </div>
          <span className="shrink-0 rounded-full border border-amber-300/60 bg-amber-400 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-950">
            Store Sign In
          </span>
        </header>

        <div className="flex flex-1 items-center justify-center px-4 py-6 sm:px-8 sm:py-10">
          <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-5 shadow-soft sm:p-8 lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none">
            <div className="mb-5 hidden justify-center md:flex lg:hidden">
              <img
                src="/grosari-logo.png"
                alt="Grosari POS — Sari-Sari Store & Grocery POS System"
                className="h-auto w-[min(100%,16rem)] object-contain"
              />
            </div>

            <div className="mb-5 lg:mb-6">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-2xl font-black tracking-tight text-slate-950 sm:text-3xl">Welcome back</h2>
                {isOffline && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800">
                    <WifiOff size={12} /> Offline Mode
                  </span>
                )}
              </div>
              <p className="mt-2 text-sm text-slate-500">Sign in with your username and password.</p>
            </div>

          {location.state?.notice && (
            <div role="status" className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              {location.state.notice}
            </div>
          )}

          {statusMessage && !error && !isLocked && (
            <div role="status" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
              {statusMessage}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4 sm:space-y-5">
            {isLocked ? (
              <div
                role="alert"
                data-testid="pin-lockout-alert"
                className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900"
              >
                Too many failed login attempts. Try again in{' '}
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

            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Username</span>
              <span className="relative block">
                <UserRound size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  id="login-username"
                  type="text"
                  required
                  maxLength={12}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="username"
                  value={usernameInput}
                  onChange={(e) => {
                    setUsernameInput(sanitizeUsernameInput(e.target.value))
                    setError('')
                  }}
                  placeholder="Enter your username"
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-3 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
                />
              </span>
            </label>

            <label className="block">
              <span className="mb-1.5 block text-sm font-semibold text-slate-700">Password</span>
              <span className="relative block">
                <Lock size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  id="login-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  maxLength={64}
                  autoComplete="current-password"
                  value={password}
                  disabled={submitting || isLocked}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="min-h-12 w-full rounded-xl border border-slate-200 pl-10 pr-12 text-base outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 disabled:bg-slate-100 sm:text-sm"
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
            </label>

            <button
              type="submit"
              disabled={submitting || isLocked}
              className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sari-700 px-4 text-sm font-bold text-white shadow-sm transition hover:bg-sari-800 focus:outline-none focus:ring-4 focus:ring-sari-100 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLocked ? `Locked (${countdownText})` : submitting ? 'Signing in…' : 'Sign In'}
            </button>
          </form>

          <div className="mt-4 text-center sm:mt-5">
            <Link to="/forgot-password" className="inline-flex min-h-11 items-center justify-center px-2 text-sm font-semibold text-sari-700 hover:text-sari-800">
              Forgot password?
            </Link>
          </div>

            <p className="mt-4 text-center text-sm text-slate-500 sm:mt-5">
              New to Grosari POS?{' '}
              <Link to="/signup" className="inline-flex min-h-11 items-center justify-center px-1 font-bold text-sari-700 hover:text-sari-800">
                Create your store account
              </Link>
            </p>
          </div>
        </div>
      </section>
    </main>
  )
}
