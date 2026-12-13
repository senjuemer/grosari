import { db } from '../database/localDb'
import { createSecureUuid } from '../database/localScope'
import {
  buildAvatarObjectPath,
  cacheAvatarLocally,
  fileToDataUrl,
  purgeCachedAvatarLocally,
  validateAvatarFile,
} from './avatarStorage'
import { derivePinVerifier } from './mobilePinAuth'
import { isValidPin, normalizePhMobile } from '../utils/phMobile'
import { buildFullName, formatFullName, normalizeNamePart } from '../utils/name'
import { isLocalOnlyMode } from './supabase'

function requireOwner(user) {
  if (!user?.id || !user?.storeId || user.storeRole !== 'owner' || !user.offlineAuthenticated) {
    throw new Error('Only an active local Store Owner can manage staff.')
  }
  if (!isLocalOnlyMode()) throw new Error('Local staff management is only available in local-only mode.')
}

function requireCashierId(employeeId) {
  if (typeof employeeId !== 'string' || !employeeId.trim()) {
    throw new Error('A valid cashier account is required.')
  }
}

async function findCashier(user, employeeId) {
  requireCashierId(employeeId)
  const rows = await db.localPinAuth.where('storeId').equals(user.storeId).toArray()
  const record = rows.find((row) => row.userId === employeeId && row.storeRole === 'cashier')
  if (!record) throw new Error('Cashier account was not found on this device.')
  return record
}

function publicCashier(record) {
  return {
    user_id: record.userId,
    role: 'cashier',
    status: record.status === 'inactive' ? 'inactive' : 'active',
    first_name: record.firstName || '',
    last_name: record.lastName || '',
    display_name: formatFullName(record),
    mobile_number: record.mobileNumber,
    avatar_path: record.avatarPath || null,
  }
}

export async function listStaff({ user } = {}) {
  requireOwner(user)
  const records = await db.localPinAuth.where('storeId').equals(user.storeId).toArray()
  return {
    memberships: records
      .filter((record) => record.storeRole === 'cashier')
      .map(publicCashier),
    transportEnabled: false,
    localOnly: true,
  }
}

export async function createMobileCashier({
  user,
  firstName,
  lastName,
  fullName,
  mobileNumber,
  pin,
  confirmPin,
  avatarFile = null,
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
  const normalizedMobile = normalizePhMobile(mobileNumber)
  if (!normalizedMobile) throw new Error('Enter a valid Philippine mobile number (+639XXXXXXXXX).')
  if (!isValidPin(pin)) throw new Error('PIN must be exactly 6 numeric digits.')
  if (pin !== confirmPin) throw new Error('PIN entries do not match.')

  const mime = avatarFile ? validateAvatarFile(avatarFile) : null
  const avatarDataUrl = avatarFile ? await fileToDataUrl(avatarFile) : null
  if (avatarFile && !avatarDataUrl) throw new Error('Could not read the selected profile picture.')
  const userId = createSecureUuid()
  const avatarPath = mime ? buildAvatarObjectPath(user.storeId, userId, mime) : null
  const verifier = await derivePinVerifier(pin)
  const record = {
    mobileNumber: normalizedMobile,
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
    saltHex: verifier.saltHex,
    hashHex: verifier.hashHex,
    iterations: verifier.iterations,
    failedAttempts: 0,
    lockedUntil: 0,
    updatedAt: new Date().toISOString(),
  }

  try {
    await db.localPinAuth.add(record)
  } catch (error) {
    if (error.name === 'ConstraintError') {
      throw new Error('An account with this mobile number already exists on this device.')
    }
    throw error
  }

  if (avatarDataUrl) {
    await cacheAvatarLocally({ storeId: user.storeId, userId, avatarPath, dataUrl: avatarDataUrl })
  }
  return publicCashier(record)
}

export async function updateCashierInformation({
  user,
  employeeId,
  firstName,
  lastName,
  displayName,
  mobileNumber,
} = {}) {
  requireOwner(user)
  const current = await findCashier(user, employeeId)
  const hasNameParts = firstName !== undefined || lastName !== undefined
  const cleanedFirstName = normalizeNamePart(firstName)
  const cleanedLastName = normalizeNamePart(lastName)
  const cleanedName = hasNameParts
    ? buildFullName(cleanedFirstName, cleanedLastName)
    : normalizeNamePart(displayName)
  const normalizedMobile = normalizePhMobile(mobileNumber)
  if (!cleanedName || cleanedName.length > 120 || (hasNameParts && (!cleanedFirstName || !cleanedLastName))) {
    throw new Error('Cashier first and last names are required.')
  }
  if (!normalizedMobile) throw new Error('Enter a valid Philippine mobile number (+639XXXXXXXXX).')

  const updated = {
    ...current,
    displayName: cleanedName,
    firstName: hasNameParts ? cleanedFirstName : null,
    lastName: hasNameParts ? cleanedLastName : null,
    mobileNumber: normalizedMobile,
    updatedAt: new Date().toISOString(),
  }
  try {
    await db.transaction('rw', db.localPinAuth, async () => {
      const duplicate = await db.localPinAuth.get(normalizedMobile)
      if (duplicate && duplicate.userId !== employeeId) {
        throw new Error('An account with this mobile number already exists on this device.')
      }
      if (current.mobileNumber !== normalizedMobile) {
        await db.localPinAuth.add(updated)
        await db.localPinAuth.delete(current.mobileNumber)
      } else {
        await db.localPinAuth.put(updated)
      }
    })
  } catch (error) {
    if (error.name === 'ConstraintError') {
      throw new Error('An account with this mobile number already exists on this device.')
    }
    throw error
  }
  return publicCashier(updated)
}

export async function updateCashierAvatar({ user, employeeId, file } = {}) {
  requireOwner(user)
  const current = await findCashier(user, employeeId)
  if (!file) {
    await db.localPinAuth.update(current.mobileNumber, {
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
  await db.localPinAuth.update(current.mobileNumber, {
    avatarPath,
    updatedAt: new Date().toISOString(),
  })
  return { avatar_path: avatarPath }
}

export async function resetCashierPin({
  user,
  employeeId,
  newPin,
  confirmPin,
} = {}) {
  requireOwner(user)
  const current = await findCashier(user, employeeId)
  if (!isValidPin(newPin)) throw new Error('New PIN must be exactly 6 numeric digits.')
  if (newPin !== confirmPin) throw new Error('PIN entries do not match.')
  const verifier = await derivePinVerifier(newPin)
  await db.localPinAuth.update(current.mobileNumber, {
    saltHex: verifier.saltHex,
    hashHex: verifier.hashHex,
    iterations: verifier.iterations,
    failedAttempts: 0,
    lockedUntil: 0,
    updatedAt: new Date().toISOString(),
  })
  return true
}

async function setCashierStatus({ user, employeeId, status }) {
  requireOwner(user)
  const current = await findCashier(user, employeeId)
  await db.localPinAuth.update(current.mobileNumber, {
    status,
    updatedAt: new Date().toISOString(),
  })
  return true
}

export async function disableCashier({ user, employeeId } = {}) {
  return setCashierStatus({ user, employeeId, status: 'inactive' })
}

export async function enableCashier({ user, employeeId } = {}) {
  return setCashierStatus({ user, employeeId, status: 'active' })
}

export async function deleteCashier({ user, employeeId } = {}) {
  requireOwner(user)
  const current = await findCashier(user, employeeId)
  await db.localPinAuth.delete(current.mobileNumber)
  await purgeCachedAvatarLocally(user.storeId, employeeId)
  return true
}
