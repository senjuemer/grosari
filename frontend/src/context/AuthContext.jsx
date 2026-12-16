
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
import { buildApiUrl } from '../services/apiBaseUrl'
import { bootstrapStoreFromCloud } from '../services/storeBootstrap'
import { toBigIntId } from '../database/deviceIdentity'
import { fromDbPhMobile } from '../utils/phMobile'
import { formatFullName, normalizeNamePart } from '../utils/name'
import { isOwnerRoleValue, normalizeUserRoleFields } from '../utils/userRole'
import {
  changePasswordWithCurrent as changePasswordWithCurrentService,
  clearApiSessionToken,
  fetchForgotPasswordQuestion as fetchForgotPasswordQuestionService,
  getApiSessionToken,
  loginWithUsernamePassword as loginWithUsernamePasswordService,
  resetPasswordWithSecurityAnswer as resetPasswordWithSecurityAnswerService,
  signUpWithUsernamePassword as signUpWithUsernamePasswordService,
  updateLocalOwnerProfile as updateLocalOwnerProfileService,
  updateSecurityQuestion as updateSecurityQuestionService,
  verifyCurrentPassword as verifyCurrentPasswordService,
  verifyForgotPasswordAnswer as verifyForgotPasswordAnswerService,
} from '../services/mobilePinAuth'

const OFFLINE_SESSION_KEY = 'grosari:offline-session'

function readOfflineSession() {
  try {
    const raw = sessionStorage.getItem(OFFLINE_SESSION_KEY)
      || (typeof localStorage !== 'undefined' ? localStorage.getItem(OFFLINE_SESSION_KEY) : null)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (parsed?.id && parsed?.storeId) {
      const normalized = normalizeUserRoleFields(parsed)
      sessionStorage.setItem(OFFLINE_SESSION_KEY, JSON.stringify(normalized))
      return normalized
    }
    return null
  } catch {
    return null
  }
}

function writeOfflineSession(userProfile) {
  try {
    if (!userProfile) {
      sessionStorage.removeItem(OFFLINE_SESSION_KEY)
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(OFFLINE_SESSION_KEY)
      }
    } else {
      const serialized = JSON.stringify(userProfile)
      sessionStorage.setItem(OFFLINE_SESSION_KEY, serialized)
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(OFFLINE_SESSION_KEY, serialized)
      }
    }
  } catch {
    /* ignore storage limits */
  }
}

const AuthContext = createContext(null)

async function getGrosariUser(authUser, selectedStoreId) {
  if (!authUser) return null

  const uid = toBigIntId(authUser.id) ?? authUser.id
  const { data, error } = await supabase
    .from('users')
    .select('user_id,store_id,username,mobile_number,first_name,last_name,profile_picture,role,status,security_question')
    .eq('user_id', uid)
    .eq('status', 'active')
    .limit(1000)

  if (error) {
    throw new Error(`Could not load your store membership: ${error.message}`)
  }

  if (!Array.isArray(data) || data.length >= 1000) throw new Error('Store membership listing is incomplete. Retry or contact support.')
  const activeUsers = data.filter((row) => row.status === 'active' && row.store_id != null)
  const storeIds = [...new Set(activeUsers.map((row) => row.store_id))]
  const storeNameById = new Map()
  if (storeIds.length > 0) {
    const { data: stores } = await supabase
      .from('store')
      .select('store_id,store_name')
      .in('store_id', storeIds)
    if (Array.isArray(stores)) {
      stores.forEach((s) => storeNameById.set(String(s.store_id), s.store_name || String(s.store_id)))
    }
  }

  const memberships = activeUsers.map((row) => ({
    storeId: String(row.store_id),
    storeRole: String(row.role || '').trim().toLowerCase(),
    storeName: storeNameById.get(String(row.store_id)) || String(row.store_id),
  }))
  if (memberships.some((row) => !row.storeId || !['owner', 'cashier'].includes(row.storeRole))) {
    throw new Error('Your account has an unsupported store role.')
  }
  const primaryUser = activeUsers[0] || data[0] || null
  const firstName = normalizeNamePart(primaryUser?.first_name || authUser.user_metadata?.first_name)
  const lastName = normalizeNamePart(primaryUser?.last_name || authUser.user_metadata?.last_name)
  const rawMetaName = String(authUser.user_metadata?.full_name || authUser.user_metadata?.display_name || '').trim()
  const safeMetaName = rawMetaName && !rawMetaName.includes('@') ? rawMetaName : ''
  const base = {
    id: primaryUser?.user_id != null ? String(primaryUser.user_id) : String(authUser.id),
    username: primaryUser?.username ? String(primaryUser.username).toLowerCase() : null,
    mobileNumber: fromDbPhMobile(primaryUser?.mobile_number) || '',
    avatarPath: primaryUser?.profile_picture || null,
    securityQuestion: primaryUser?.security_question || null,
    firstName,
    lastName,
    displayName: formatFullName({ firstName, lastName, displayName: safeMetaName }),
    memberships,
  }
  if (!memberships.length) {
    return {
      ...base,
      role: 'onboarding',
      storeRole: null,
      storeId: null,
      needsOnboarding: true,
      memberships,
    }
  }

  const membership = memberships.find((row) => String(row.storeId) === String(selectedStoreId)) || (memberships.length === 1 ? memberships[0] : null)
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
  const hasHydratedRef = useRef(false)
  const lastProfileSyncAtRef = useRef(0)
  const profileSyncInFlightRef = useRef(null)

  const refreshSession = useCallback(async (options = {}) => {
    const currentRequest = ++requestId.current

    if (!hasHydratedRef.current || options.showLoading) {
      setLoading(true)
    }
    setSessionError('')

    try {
      const { data, error } = await supabase.auth.getUser()

      if (error) {
        const errStatus = error?.status ?? error?.response?.status ?? 0
        // A missing or expired session is not a server failure.
        if (
          errStatus === 401 ||
          errStatus === 403 ||
          /auth session missing|session.*missing|invalid.*refresh token/i.test(
            error.message || ''
          )
        ) {
          const offlineUser = readOfflineSession()
          if (currentRequest === requestId.current) {
            setUser((current) => {
              if (!offlineUser) return null
              if (
                current
                && String(current.id) === String(offlineUser.id)
                && String(current.storeId ?? '') === String(offlineUser.storeId ?? '')
                && current.storeRole === offlineUser.storeRole
              ) {
                return current
              }
              return offlineUser
            })
            if (offlineUser?.storeId && getApiSessionToken() && !hasHydratedRef.current) {
              void bootstrapStoreFromCloud({ user: offlineUser, notify: false }).catch(() => {})
            }
          }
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
      const offlineUser = (Boolean(supabase?.isLocalStub) || Boolean(getApiSessionToken()) || (import.meta.env.MODE !== 'test' && import.meta.env.VITE_LOCAL_ONLY === 'true') || (typeof navigator !== 'undefined' && navigator.onLine === false))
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
        hasHydratedRef.current = true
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

    const stripMediaQuery = (url) => (typeof url === 'string' ? url.split('#')[0].split('?')[0] : null)

    const syncUserProfileFromServer = async ({ force = false } = {}) => {
      const token = getApiSessionToken()
      if (!token || !active) return null
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return null
      if (supabase?.isLocalStub) return null
      const now = Date.now()
      if (!force && now - lastProfileSyncAtRef.current < 15_000) return null
      if (profileSyncInFlightRef.current) return profileSyncInFlightRef.current
      const pendingFetch = (async () => {
        try {
          lastProfileSyncAtRef.current = Date.now()
          const response = await fetch(buildApiUrl('/api/auth/profile'), {
            method: 'GET',
            credentials: 'omit',
            headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
          })
          if (!response.ok || !active) return null
          const payload = await response.json().catch(() => ({}))
          const serverUser = payload?.user
          if (!serverUser || !active) return null
          const firstName = normalizeNamePart(serverUser.first_name)
          const lastName = normalizeNamePart(serverUser.last_name)
          const displayName = formatFullName({ firstName, lastName }) || serverUser.username
          const nextUsername = serverUser.username ? String(serverUser.username).toLowerCase() : null
          const nextAvatarPath = serverUser.profile_picture ?? payload.avatarPath ?? null
          const nextAvatarUrl = payload.avatarUrl ?? serverUser.avatarUrl ?? null
          const nextSecurityQuestion = serverUser.security_question ?? null
          const rawServerRole = String(serverUser.role || '').trim().toLowerCase()
          const hasValidServerRole = rawServerRole === 'owner' || rawServerRole === 'admin' || rawServerRole === 'cashier'
          const nextStoreRole = hasValidServerRole ? (isOwnerRoleValue(rawServerRole) ? 'owner' : 'cashier') : null
          const nextRole = nextStoreRole ? (nextStoreRole === 'owner' ? 'admin' : 'cashier') : null
          setUser((current) => {
            if (!current || String(current.id) !== String(serverUser.user_id ?? current.id)) return current
            const currentAvatarPath = current.avatarPath ?? null
            const sameBaseAvatar = (
              currentAvatarPath === nextAvatarPath
              && (
                (current.avatarUrl ?? null) === nextAvatarUrl
                || (Boolean(current.avatarUrl) && Boolean(nextAvatarUrl) && stripMediaQuery(current.avatarUrl) === stripMediaQuery(nextAvatarUrl))
              )
            )
            const sameRole = !nextStoreRole || (current.storeRole === nextStoreRole && current.role === nextRole)
            if (
              current.firstName === firstName
              && current.lastName === lastName
              && current.displayName === displayName
              && current.username === nextUsername
              && sameBaseAvatar
              && (current.securityQuestion ?? null) === nextSecurityQuestion
              && sameRole
            ) {
              return current
            }
            const updated = {
              ...current,
              firstName,
              lastName,
              displayName,
              ...(nextUsername ? { username: nextUsername } : {}),
              avatarPath: nextAvatarPath,
              profile_picture: nextAvatarPath,
              avatarUrl: nextAvatarUrl,
              ...(nextSecurityQuestion !== null ? { securityQuestion: nextSecurityQuestion } : {}),
              ...(nextStoreRole ? { storeRole: nextStoreRole, role: nextRole } : {}),
            }
            writeOfflineSession(updated)
            return updated
          })
          return serverUser
        } catch {
          return null
        } finally {
          profileSyncInFlightRef.current = null
        }
      })()
      profileSyncInFlightRef.current = pendingFetch
      return pendingFetch
    }

    const onRemoteProfileSync = (event) => {
      if (event?.detail?.source === 'auth-profile') return
      void syncUserProfileFromServer({ force: event?.type === 'grosari:profile-updated' })
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('grosari:remote-sync', onRemoteProfileSync)
      window.addEventListener('grosari:profile-updated', onRemoteProfileSync)
    }

    return () => {
      active = false
      requestId.current += 1
      subscription.unsubscribe()
      if (typeof window !== 'undefined') {
        window.removeEventListener('grosari:remote-sync', onRemoteProfileSync)
        window.removeEventListener('grosari:profile-updated', onRemoteProfileSync)
      }
    }
  }, [refreshSession])

  const loginWithPassword = useCallback(async ({ username, password, onStatusChange = null }) => {
    const currentRequest = ++requestId.current
    setSessionError('')
    const outcome = await loginWithUsernamePasswordService({ username, password, onStatusChange })
    if (currentRequest !== requestId.current) throw new Error('Your session changed. Sign in again.')
    writeOfflineSession(outcome.user)
    setUser(outcome.user)
    if (outcome.user?.storeId) {
      await bootstrapStoreFromCloud({ user: outcome.user }).catch(() => {})
    }
    return outcome.user
  }, [])

  const registerWithUsernamePassword = useCallback(async (payload) => {
    const currentRequest = ++requestId.current
    setSessionError('')
    const outcome = await signUpWithUsernamePasswordService({ ...payload, client: supabase })
    if (currentRequest !== requestId.current) throw new Error('Your session changed. Sign in again.')
    const createdUser = outcome?.user || outcome
    writeOfflineSession(createdUser?.id && createdUser?.storeId ? createdUser : null)
    setUser(createdUser)
    if (createdUser?.storeId) {
      await bootstrapStoreFromCloud({ user: createdUser }).catch(() => {})
    }
    return createdUser
  }, [])

  const fetchForgotPasswordQuestion = useCallback(async (payload) => {
    return fetchForgotPasswordQuestionService(payload)
  }, [])

  const verifyForgotPasswordAnswer = useCallback(async (payload) => {
    return verifyForgotPasswordAnswerService(payload)
  }, [])

  const resetPasswordWithSecurityAnswer = useCallback(async (payload) => {
    return resetPasswordWithSecurityAnswerService(payload)
  }, [])

  const updateSecurityQuestion = useCallback(async (payload = {}) => {
    const outcome = await updateSecurityQuestionService({ ...payload, user })
    if (outcome?.securityQuestion && user) {
      const updatedUser = { ...user, securityQuestion: outcome.securityQuestion }
      writeOfflineSession(updatedUser)
      setUser(updatedUser)
    }
    return outcome
  }, [user])

  const verifyCurrentPassword = useCallback(async (payload = {}) => {
    return verifyCurrentPasswordService({ ...payload, user })
  }, [user])

  const changePasswordWithCurrent = useCallback(async (payload = {}) => {
    return changePasswordWithCurrentService({ ...payload, user })
  }, [user])

  const updateMyProfile = useCallback(async (payload = {}) => {
    const saved = await updateLocalOwnerProfileService({ ...payload, user })
    const updatedUser = { ...user, ...saved }
    writeOfflineSession(updatedUser)
    setUser(updatedUser)
    return updatedUser
  }, [user])

  const updateOfflineUserProfile = useCallback((updates = {}) => {
    if (!user?.offlineAuthenticated && !user?.apiAuthenticated) {
      throw new Error('An active local account session is required.')
    }
    const updatedUser = {
      ...user,
      ...(typeof updates.displayName === 'string' ? { displayName: updates.displayName } : {}),
      ...(typeof updates.firstName === 'string' ? { firstName: updates.firstName } : {}),
      ...(typeof updates.lastName === 'string' ? { lastName: updates.lastName } : {}),
      ...(typeof updates.username === 'string' ? { username: updates.username } : {}),
      ...(typeof updates.securityQuestion === 'string' ? { securityQuestion: updates.securityQuestion } : {}),
      ...(typeof updates.mobileNumber === 'string' ? { mobileNumber: updates.mobileNumber } : {}),
      ...(typeof updates.avatarPath === 'string' || updates.avatarPath === null ? { avatarPath: updates.avatarPath, profile_picture: updates.avatarPath } : {}),
      ...(typeof updates.profile_picture === 'string' || updates.profile_picture === null ? { profile_picture: updates.profile_picture, avatarPath: updates.profile_picture } : {}),
      ...(typeof updates.avatarUrl === 'string' || updates.avatarUrl === null ? { avatarUrl: updates.avatarUrl } : {}),
    }
    writeOfflineSession(updatedUser)
    setUser(updatedUser)
    return updatedUser
  }, [user])

  const logout = useCallback(async () => {
    requestId.current += 1
    writeOfflineSession(null)
    clearApiSessionToken()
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
    const apiToken = getApiSessionToken()
    if (apiToken) return apiToken
    const { data, error } = await supabase.auth.getSession()
    if (!error && data.session?.access_token) return data.session.access_token
    return null
  }, [])

  const value = useMemo(
    () => ({
      user,
      loading,
      sessionError,
      refreshSession,
      loginWithPassword,
      loginWithPin: loginWithPassword,
      registerWithUsernamePassword,
      registerWithMobilePin: registerWithUsernamePassword,
      fetchForgotPasswordQuestion,
      verifyForgotPasswordAnswer,
      resetPasswordWithSecurityAnswer,
      resetPassword: resetPasswordWithSecurityAnswer,
      verifyCurrentPassword,
      changePasswordWithCurrent,
      updateSecurityQuestion,
      updateMyProfile,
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
      loginWithPassword,
      registerWithUsernamePassword,
      fetchForgotPasswordQuestion,
      verifyForgotPasswordAnswer,
      resetPasswordWithSecurityAnswer,
      verifyCurrentPassword,
      changePasswordWithCurrent,
      updateSecurityQuestion,
      updateMyProfile,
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
