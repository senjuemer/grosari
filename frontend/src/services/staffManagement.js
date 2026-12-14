import { db } from '../database/localDb'
import { createSecureUuid } from '../database/localScope'
import {
  buildAvatarObjectPath,
  cacheAvatarLocally,
  fileToDataUrl,
  purgeCachedAvatarLocally,
  validateAvatarFile,
} from './avatarStorage'
import { derivePasswordVerifier, getApiSessionToken } from './mobilePinAuth'
import { isValidPassword, normalizeUsername } from '../utils/authCredentials'
import { buildFullName, formatFullName, normalizeNamePart } from '../utils/name'
import { isLocalOnlyMode, supabase } from './supabase'

function getApiBaseUrl() {
  return String(import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '')
}

async function resolveStaffToken() {
  try {
    const { data } = await supabase.auth.getSession()
    if (data?.session?.access_token) return data.session.access_token
  } catch {
    /* ignore */
  }
  return getApiSessionToken()
}

async function staffApiRequest(path, { method = 'GET', body = null, fetchImpl = globalThis.fetch } = {}) {
  const token = await resolveStaffToken()
  if (!token) {
    throw new Error('Your session has expired. Sign in again to manage staff.')
  }
  const response = await fetchImpl(`${getApiBaseUrl()}/api${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
      ...(body != null ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body != null ? { body: JSON.stringify(body) } : {}),
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(payload?.message || payload?.error?.message || `Staff request failed (${response.status}).`)
  }
  return payload
}

function requireOwner(user) {
  if (!user?.id || !user?.storeId || user.storeRole !== 'owner') {
    throw new Error(isLocalOnlyMode()
      ? 'Only an active local Store Owner can manage staff.'
      : 'Only an active Store Owner can manage staff.')
  }
  if (isLocalOnlyMode() && !user.offlineAuthenticated) {
    throw new Error('Only an active local Store Owner can manage staff.')
  }
}

function requireCashierId(employeeId) {
  const idStr = employeeId == null ? '' : String(employeeId).trim()
  if (!idStr) {
    throw new Error('A valid cashier account is required.')
  }
  return idStr
}

function publicBackendCashier(row) {
  return {
    user_id: String(row.user_id ?? row.id),
    role: row.role || 'cashier',
    status: row.status === 'active' ? 'active' : 'inactive',
    first_name: row.first_name || '',
    last_name: row.last_name || '',
    display_name: formatFullName({ firstName: row.first_name, lastName: row.last_name }),
    username: row.username ? String(row.username).toLowerCase() : '',
    avatar_path: row.profile_picture || row.avatar_path || null,
  }
}

async function findCashier(user, employeeId) {
  requireCashierId(employeeId)
  const rows = await db.localUserAuth.where('storeId').equals(user.storeId).toArray()
  const record = rows.find((row) => row.userId === employeeId && row.storeRole === 'cashier')
  if (!record) throw new Error('Cashier account was not found on this device.')
  return record
}

function publicCashier(record) {
  return {
    user_id: record.userId,
    role: 'cashier',
    status: (record.status === 'inactive' || record.status === 'disabled') ? 'inactive' : 'active',
    first_name: record.firstName || '',
    last_name: record.lastName || '',
    display_name: formatFullName(record),
    username: record.username,
    avatar_path: record.avatarPath || null,
  }
}

export async function listStaff({ user, fetchImpl = globalThis.fetch } = {}) {
  requireOwner(user)
  if (!isLocalOnlyMode()) {
    const payload = await staffApiRequest(`/stores/${encodeURIComponent(user.storeId)}/staff`, { fetchImpl })
    const rows = Array.isArray(payload?.rows) ? payload.rows : []
    return {
      memberships: rows.filter((row) => row.role === 'cashier').map(publicBackendCashier),
      transportEnabled: true,
      localOnly: false,
    }
  }
  const records = await db.localUserAuth.where('storeId').equals(user.storeId).toArray()
  return {
    memberships: records
      .filter((record) => record.storeRole === 'cashier')
      .map(publicCashier),
    transportEnabled: false,
    localOnly: true,
  }
}

export async function createStaffCashier({
  user,
  firstName,
  lastName,
  fullName,
  username,
  password,
  confirmPassword,
  avatarFile = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  requireOwner(user)
  const hasNameParts = firstName !== undefined || lastName !== undefined
  const cleanFirstName = normalizeNamePart(firstName)
  const cleanLastName = normalizeNamePart(lastName)
  const cleanName = hasNameParts
    ? buildFullName(cleanFirstName, cleanLastName)
    : normalizeNamePart(fullName)
  if (!cleanName || cleanName.length > 120 || (hasNameParts && (!cleanFirstName || !cleanLastName))) {
    throw new Error('Cashier first and last names are required and must be 120 characters or fewer.')
  }
  const cleanUsername = normalizeUsername(username)
  if (!cleanUsername) throw new Error('Username must be 3 to 12 English letters and numbers only.')
  if (!isValidPassword(password)) {
    throw new Error('Password must be at least 6 characters and combine letters and numbers.')
  }
  if (password !== confirmPassword) throw new Error('Passwords do not match.')

  const mime = avatarFile ? validateAvatarFile(avatarFile) : null
  const avatarDataUrl = avatarFile ? await fileToDataUrl(avatarFile) : null
  if (avatarFile && !avatarDataUrl) throw new Error('Could not read the selected profile picture.')

  if (!isLocalOnlyMode()) {
    const first = cleanFirstName || cleanName.split(/\s+/)[0] || cleanName
    const last = cleanLastName || cleanName.split(/\s+/).slice(1).join(' ') || cleanName
    const created = await staffApiRequest(`/stores/${encodeURIComponent(user.storeId)}/staff`, {
      method: 'POST',
      body: {
        firstName: first,
        lastName: last,
        username: cleanUsername,
        password,
      },
      fetchImpl,
    })
    let row = created?.data
    if (avatarDataUrl && row?.user_id != null) {
      const avatarRes = await staffApiRequest(
        `/stores/${encodeURIComponent(user.storeId)}/users/${encodeURIComponent(row.user_id)}/avatar`,
        {
          method: 'POST',
          body: { imageDataUrl: avatarDataUrl },
          fetchImpl,
        },
      )
      if (avatarRes?.data) row = avatarRes.data
    }
    return publicBackendCashier(row)
  }

  const userId = createSecureUuid()
  const avatarPath = mime ? buildAvatarObjectPath(user.storeId, userId, mime) : null
  const verifier = await derivePasswordVerifier(password)
  const record = {
    username: cleanUsername,
    userId,
    storeId: user.storeId,
    storeName: user.storeName || 'Grosari Store',
    storeRole: 'cashier',
    role: 'cashier',
    displayName: cleanName,
    firstName: hasNameParts ? cleanFirstName : null,
    lastName: hasNameParts ? cleanLastName : null,
    avatarPath,
    status: 'active',
    passwordHash: verifier.encoded,
    saltHex: verifier.saltHex,
    hashHex: verifier.hashHex,
    iterations: verifier.iterations,
    failedAttempts: 0,
    lockedUntil: 0,
    updatedAt: new Date().toISOString(),
  }

  try {
    await db.localUserAuth.add(record)
  } catch (error) {
    if (error.name === 'ConstraintError') {
      throw new Error('An account with this username already exists on this device.')
    }
    throw error
  }

  if (avatarDataUrl) {
    await cacheAvatarLocally({ storeId: user.storeId, userId, avatarPath, dataUrl: avatarDataUrl })
  }
  return publicCashier(record)
}

export const createMobileCashier = createStaffCashier

export async function updateCashierInformation({
  user,
  employeeId,
  firstName,
  lastName,
  displayName,
  username,
  fetchImpl = globalThis.fetch,
} = {}) {
  requireOwner(user)
  const targetId = requireCashierId(employeeId)
  const hasNameParts = firstName !== undefined || lastName !== undefined
  const cleanedFirstName = normalizeNamePart(firstName)
  const cleanedLastName = normalizeNamePart(lastName)
  const cleanedName = hasNameParts
    ? buildFullName(cleanedFirstName, cleanedLastName)
    : normalizeNamePart(displayName)
  const cleanUsername = normalizeUsername(username)
  if (!cleanedName || cleanedName.length > 120 || (hasNameParts && (!cleanedFirstName || !cleanedLastName))) {
    throw new Error('Cashier first and last names are required.')
  }
  if (!cleanUsername) throw new Error('Username must be 3 to 12 English letters and numbers only.')

  if (!isLocalOnlyMode()) {
    const first = cleanedFirstName || cleanedName.split(/\s+/)[0] || cleanedName
    const last = cleanedLastName || cleanedName.split(/\s+/).slice(1).join(' ') || cleanedName
    const updated = await staffApiRequest(`/stores/${encodeURIComponent(user.storeId)}/staff/${encodeURIComponent(targetId)}`, {
      method: 'PATCH',
      body: {
        firstName: first,
        lastName: last,
        username: cleanUsername,
      },
      fetchImpl,
    })
    return publicBackendCashier(updated?.data)
  }

  const current = await findCashier(user, targetId)
  const updated = {
    ...current,
    displayName: cleanedName,
    firstName: hasNameParts ? cleanedFirstName : null,
    lastName: hasNameParts ? cleanedLastName : null,
    username: cleanUsername,
    updatedAt: new Date().toISOString(),
  }
  try {
    await db.transaction('rw', db.localUserAuth, async () => {
      const duplicate = await db.localUserAuth.get(cleanUsername)
      if (duplicate && duplicate.userId !== employeeId) {
        throw new Error('An account with this username already exists on this device.')
      }
      if (current.username !== cleanUsername) {
        await db.localUserAuth.add(updated)
        await db.localUserAuth.delete(current.username)
      } else {
        await db.localUserAuth.put(updated)
      }
    })
  } catch (error) {
    if (error.name === 'ConstraintError') {
      throw new Error('An account with this username already exists on this device.')
    }
    throw error
  }
  return publicCashier(updated)
}

export async function updateCashierAvatar({ user, employeeId, file, fetchImpl = globalThis.fetch } = {}) {
  requireOwner(user)
  const targetId = requireCashierId(employeeId)
  if (!isLocalOnlyMode()) {
    if (!file) {
      await staffApiRequest(`/stores/${encodeURIComponent(user.storeId)}/users/${encodeURIComponent(targetId)}/avatar`, {
        method: 'DELETE',
        fetchImpl,
      })
      return { avatar_path: null }
    }
    validateAvatarFile(file)
    const dataUrl = await fileToDataUrl(file)
    if (!dataUrl) throw new Error('Could not read the selected profile picture.')
    const res = await staffApiRequest(`/stores/${encodeURIComponent(user.storeId)}/users/${encodeURIComponent(targetId)}/avatar`, {
      method: 'POST',
      body: { imageDataUrl: dataUrl },
      fetchImpl,
    })
    return { avatar_path: res?.data?.profile_picture || null }
  }
  const current = await findCashier(user, targetId)
  if (!file) {
    await db.localUserAuth.update(current.username, {
      avatarPath: null,
      updatedAt: new Date().toISOString(),
    })
    await purgeCachedAvatarLocally(user.storeId, employeeId)
    return { avatar_path: null }
  }
  const mime = validateAvatarFile(file)
  const dataUrl = await fileToDataUrl(file)
  if (!dataUrl) throw new Error('Could not read the selected profile picture.')
  const avatarPath = buildAvatarObjectPath(user.storeId, employeeId, mime)
  await cacheAvatarLocally({ storeId: user.storeId, userId: employeeId, avatarPath, dataUrl })
  await db.localUserAuth.update(current.username, {
    avatarPath,
    updatedAt: new Date().toISOString(),
  })
  return { avatar_path: avatarPath }
}

export async function resetCashierPassword({
  user,
  employeeId,
  newPassword,
  confirmPassword,
  fetchImpl = globalThis.fetch,
} = {}) {
  requireOwner(user)
  const targetId = requireCashierId(employeeId)
  if (!isValidPassword(newPassword)) {
    throw new Error('Password must be at least 6 characters and combine letters and numbers.')
  }
  if (newPassword !== confirmPassword) throw new Error('Passwords do not match.')
  if (!isLocalOnlyMode()) {
    await staffApiRequest(`/stores/${encodeURIComponent(user.storeId)}/staff/${encodeURIComponent(targetId)}`, {
      method: 'PATCH',
      body: { password: newPassword },
      fetchImpl,
    })
    return true
  }
  const current = await findCashier(user, targetId)
  const verifier = await derivePasswordVerifier(newPassword)
  await db.localUserAuth.update(current.username, {
    passwordHash: verifier.encoded,
    saltHex: verifier.saltHex,
    hashHex: verifier.hashHex,
    iterations: verifier.iterations,
    failedAttempts: 0,
    lockedUntil: 0,
    updatedAt: new Date().toISOString(),
  })
  return true
}

export const resetCashierPin = resetCashierPassword

async function setCashierStatus({ user, employeeId, status, fetchImpl = globalThis.fetch }) {
  requireOwner(user)
  const targetId = requireCashierId(employeeId)
  if (!isLocalOnlyMode()) {
    await staffApiRequest(`/stores/${encodeURIComponent(user.storeId)}/staff/${encodeURIComponent(targetId)}`, {
      method: 'PATCH',
      body: { status: status === 'inactive' ? 'disabled' : 'active' },
      fetchImpl,
    })
    return true
  }
  const current = await findCashier(user, targetId)
  await db.localUserAuth.update(current.username, {
    status,
    updatedAt: new Date().toISOString(),
  })
  return true
}

export async function disableCashier({ user, employeeId, fetchImpl } = {}) {
  return setCashierStatus({ user, employeeId, status: 'inactive', fetchImpl })
}

export async function enableCashier({ user, employeeId, fetchImpl } = {}) {
  return setCashierStatus({ user, employeeId, status: 'active', fetchImpl })
}

export async function deleteCashier({ user, employeeId, fetchImpl = globalThis.fetch } = {}) {
  requireOwner(user)
  const targetId = requireCashierId(employeeId)
  if (!isLocalOnlyMode()) {
    await staffApiRequest(`/stores/${encodeURIComponent(user.storeId)}/staff/${encodeURIComponent(targetId)}`, {
      method: 'DELETE',
      fetchImpl,
    })
    return true
  }
  const current = await findCashier(user, targetId)
  await db.localUserAuth.delete(current.username)
  await purgeCachedAvatarLocally(user.storeId, targetId)
  return true
}
