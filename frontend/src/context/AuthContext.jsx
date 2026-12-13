
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { supabase } from '../services/supabase'
import { formatFullName, normalizeNamePart } from '../utils/name'
import {
  loginWithMobilePin as loginWithMobilePinService,
  resetPinWithOtp as resetPinWithOtpService,
  signUpWithMobilePin as signUpWithMobilePinService,
} from '../services/mobilePinAuth'

const OFFLINE_SESSION_KEY = 'grosari:offline-session'

function readOfflineSession() {
  try {
    const raw = sessionStorage.getItem(OFFLINE_SESSION_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed?.id && parsed?.storeId ? parsed : null
  } catch {
    return null
  }
}

function writeOfflineSession(userProfile) {
  try {
    if (!userProfile) {
      sessionStorage.removeItem(OFFLINE_SESSION_KEY)
    } else {
      sessionStorage.setItem(OFFLINE_SESSION_KEY, JSON.stringify(userProfile))
    }
  } catch {
    /* ignore storage limits */
  }
}

const AuthContext = createContext(null)

async function getGrosariUser(authUser, selectedStoreId) {
  if (!authUser) return null

  const { data, error } = await supabase
    .from('store_memberships')
    .select('store_id, role, status, stores(name,status)')
    .eq('user_id', authUser.id)
    .eq('status', 'active')
    .limit(1000)

  if (error) {
    throw new Error(`Could not load your store membership: ${error.message}`)
  }

  if (!Array.isArray(data) || data.length >= 1000) throw new Error('Store membership listing is incomplete. Retry or contact support.')
  const memberships = data.filter(row => row.status === 'active' && (!row.stores || row.stores.status === 'active'))
    .map(row => ({ storeId: row.store_id, storeRole: row.role, storeName: row.stores?.name || row.store_id }))
  if (memberships.some(row => !row.storeId || !['owner', 'cashier'].includes(row.storeRole))) throw new Error('Your account has an unsupported store role.')
  const firstName = normalizeNamePart(authUser.user_metadata?.first_name)
  const lastName = normalizeNamePart(authUser.user_metadata?.last_name)
  const rawMetaName = String(authUser.user_metadata?.full_name || authUser.user_metadata?.display_name || '').trim()
  const safeMetaName = rawMetaName && !rawMetaName.includes('@') ? rawMetaName : ''
  const base = {
    id: authUser.id,
    email: authUser.email,
    firstName,
    lastName,
    displayName: formatFullName({ firstName, lastName, displayName: safeMetaName }),
    memberships,
  }
  if (!memberships.length) {
    return {
      id: authUser.id,
      email: authUser.email,
      role: 'onboarding',
      storeRole: null,
      storeId: null,
      needsOnboarding: true,
      memberships,
    }
  }

  const membership = memberships.find(row => row.storeId === selectedStoreId) || (memberships.length === 1 ? memberships[0] : null)
  if (!membership) return { ...base, role: 'store-selection', storeId: null, storeRole: null, needsOnboarding: false, needsStoreSelection: true }

  if (!['owner', 'cashier'].includes(membership.storeRole)) {
    throw new Error('Your account has an unsupported store role.')
  }

  return {
    ...base,
    role: membership.storeRole === 'owner' ? 'admin' : 'cashier',
    storeRole: membership.storeRole,
    storeId: membership.storeId,
    storeName: membership.storeName,
    needsOnboarding: false,
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)
  const [sessionError, setSessionError] = useState('')
  const requestId = useRef(0)

  const refreshSession = useCallback(async (options = {}) => {
    const currentRequest = ++requestId.current

    setLoading(true)
    setSessionError('')

    try {
      const { data, error } = await supabase.auth.getUser()

      if (error) {
        // A missing or expired session is not a server failure.
        if (
          error.status === 401 ||
          error.status === 403 ||
          /auth session missing|session.*missing|invalid.*refresh token/i.test(
            error.message || ''
          )
        ) {
          const offlineUser = readOfflineSession()
          if (currentRequest === requestId.current) setUser(offlineUser || null)
          return offlineUser || undefined
        }

        throw error
      }

      if (options.expectedActor && data.user?.id !== options.expectedActor) throw new Error('Your account changed. Select the store again.')
      const preferred = options.storeId || (data.user && sessionStorage.getItem(`grosari:selected-store:${data.user.id}`))
      const grosariUser = await getGrosariUser(data.user, preferred)
      if (options.storeId && grosariUser?.storeId !== options.storeId) throw new Error('The selected store is no longer authorized.')

      if (currentRequest === requestId.current) {
        setUser(grosariUser)
        if (grosariUser?.storeId) sessionStorage.setItem(`grosari:selected-store:${grosariUser.id}`, grosariUser.storeId)
        return grosariUser
      }
    } catch (error) {
      const offlineUser = (Boolean(supabase?.isLocalStub) || (import.meta.env.MODE !== 'test' && import.meta.env.VITE_LOCAL_ONLY === 'true') || (typeof navigator !== 'undefined' && navigator.onLine === false))
        ? readOfflineSession()
        : null
      if (offlineUser && currentRequest === requestId.current) {
        setUser(offlineUser)
        return offlineUser
      }
      if (currentRequest === requestId.current) {
        setUser(null)
        setSessionError(error.message || 'Unable to verify your session.')
      }
    } finally {
      if (currentRequest === requestId.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    let active = true

    void refreshSession()

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (
        event === 'SIGNED_IN' ||
        event === 'SIGNED_OUT' ||
        event === 'USER_UPDATED'
      ) {
        // Do not await Supabase queries inside this callback.
        setTimeout(() => {
          if (active) void refreshSession()
        }, 0)
      }
    })

    return () => {
      active = false
      requestId.current += 1
      subscription.unsubscribe()
    }
  }, [refreshSession])

  const loginWithPin = useCallback(async ({ mobileNumber, pin }) => {
    const currentRequest = ++requestId.current
    setSessionError('')
    const outcome = await loginWithMobilePinService({ mobileNumber, pin })
    if (currentRequest !== requestId.current) throw new Error('Your session changed. Sign in again.')
    writeOfflineSession(outcome.user)
    setUser(outcome.user)
    return outcome.user
  }, [])

  const registerWithMobilePin = useCallback(async (payload) => {
    const currentRequest = ++requestId.current
    setSessionError('')
    const createdUser = await signUpWithMobilePinService({ ...payload, client: supabase })
    if (currentRequest !== requestId.current) throw new Error('Your session changed. Sign in again.')
    writeOfflineSession(createdUser.offlineAuthenticated ? createdUser : null)
    setUser(createdUser)
    return createdUser
  }, [])

  const resetPin = useCallback(async (payload) => {
    return resetPinWithOtpService({ ...payload, client: supabase })
  }, [])

  const updateOfflineUserProfile = useCallback((updates = {}) => {
    if (!user?.offlineAuthenticated) throw new Error('An active local account session is required.')
    const updatedUser = {
      ...user,
      ...(typeof updates.displayName === 'string' ? { displayName: updates.displayName } : {}),
      ...(typeof updates.firstName === 'string' ? { firstName: updates.firstName } : {}),
      ...(typeof updates.lastName === 'string' ? { lastName: updates.lastName } : {}),
      ...(typeof updates.mobileNumber === 'string' ? { mobileNumber: updates.mobileNumber } : {}),
      ...(typeof updates.avatarPath === 'string' || updates.avatarPath === null ? { avatarPath: updates.avatarPath } : {}),
    }
    writeOfflineSession(updatedUser)
    setUser(updatedUser)
    return updatedUser
  }, [user])

  const logout = useCallback(async () => {
    requestId.current += 1
    writeOfflineSession(null)
    const { error } = await supabase.auth.signOut()

    if (error && (typeof navigator === 'undefined' || navigator.onLine !== false)) throw error

    setUser(null)
    setSessionError('')
  }, [])

  const selectStore = useCallback(async (storeId) => {
    const actor = user?.id
    if (!actor || !user.memberships?.some(row => row.storeId === storeId)) throw new Error('Choose an authorized store.')
    setUser(current => current ? { ...current, storeId: null, storeRole: null, role: 'store-selection', needsStoreSelection: true } : null)
    const selected = await refreshSession({ storeId, expectedActor: actor })
    if (!selected || selected.id !== actor || selected.storeId !== storeId) throw new Error('Store access could not be verified. Sign in again.')
    return selected
  }, [user, refreshSession])

  const getAccessToken = useCallback(async () => {
    const { data, error } = await supabase.auth.getSession()
    if (error || !data.session?.access_token) return null
    return data.session.access_token
  }, [])

  const value = useMemo(
    () => ({
      user,
      loading,
      sessionError,
      refreshSession,
      loginWithPin,
      registerWithMobilePin,
      resetPin,
      updateOfflineUserProfile,
      logout,
      getAccessToken,
      selectStore,
    }),
    [
      user,
      loading,
      sessionError,
      refreshSession,
      loginWithPin,
      registerWithMobilePin,
      resetPin,
      updateOfflineUserProfile,
      logout,
      getAccessToken,
      selectStore,
    ]
  )

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)

  if (!context) {
    throw new Error('useAuth must be used within AuthProvider.')
  }

  return context
}
