import { supabase } from './supabase'

const BUSINESS_TYPES = ['Sari-Sari Store', 'Grocery', 'Mini Mart', 'Other']
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function validateBusinessDetails(details = {}) {
  const name = typeof details.name === 'string' ? details.name.trim() : ''
  const type = typeof details.type === 'string' ? details.type : ''
  if (name.length < 1 || name.length > 160) throw new Error('Enter a business name between 1 and 160 characters.')
  if (!BUSINESS_TYPES.includes(type)) throw new Error('Choose a valid business type.')
  for (const [label, value, max] of [['address', details.address, 500], ['contact', details.contact, 80]]) {
    if (value != null && String(value).length > max) throw new Error(`${label} is too long.`)
  }
  const contact = String(details.contact || '').trim()
  if (contact && !/^[0-9+() .-]{7,80}$/.test(contact)) throw new Error('Enter a valid contact number.')
  return { name, type, address: String(details.address || '').trim(), contact: String(details.contact || '').trim() }
}

const recoveryKey = user => {
  if (typeof user?.id !== 'string' || !user.id.trim()) throw new Error('Sign in before recovering business setup.')
  return `grosari:onboarding:v1:${encodeURIComponent(user.id)}`
}

export function getBusinessRecovery(user, storage = globalThis.localStorage) {
  const raw = storage.getItem(recoveryKey(user))
  if (!raw) return null
  try {
    const saved = JSON.parse(raw)
    if (saved.version !== 1 || saved.userId !== user.id || !UUID_PATTERN.test(saved.requestId) || !['pending', 'confirmed'].includes(saved.status)) throw new Error()
    const payload = validateBusinessDetails(saved.payload)
    if (JSON.stringify(payload) !== JSON.stringify(saved.payload)) throw new Error()
    return { ...saved, payload }
  } catch { throw new Error('Saved business setup needs recovery review. It has not been replaced or deleted.') }
}

export async function getFirstBusinessRequest(client = supabase) {
  const { data, error } = await client.rpc('check_onboarding_eligibility')
  if (error) throw new Error('Could not verify business setup authorization. Refresh to try again.')
  const expiresAt = Date.parse(data?.expires_at)
  return UUID_PATTERN.test(data?.request_id) && Number.isFinite(expiresAt) ? { id: data.request_id, expiresAt } : null
}

export const checkOnboardingEligibility = getFirstBusinessRequest

export async function createBusiness(details, { user, client = supabase, storage = globalThis.localStorage, approvedRequest } = {}) {
  const business = validateBusinessDetails(details)
  if (!UUID_PATTERN.test(approvedRequest)) throw new Error('Business setup requires authorization.')
  const key = recoveryKey(user)
  const previous = getBusinessRecovery(user, storage)
  if (previous && (JSON.stringify(previous.payload) !== JSON.stringify(business) || approvedRequest !== previous.requestId)) throw new Error('Resume the saved business setup with its original details and recovery request ID.')
  const requestId = approvedRequest
  const recovery = previous || { version: 1, userId: user.id, payload: business, requestId, status: 'pending' }
  // Persist before transport. Storage failure must prevent an unrecoverable write.
  storage.setItem(key, JSON.stringify(recovery))
  const { data, error } = await client.rpc('create_store_with_details', {
    store_name: business.name,
    business_type: business.type,
    store_address: business.address,
    contact_number: business.contact,
    request_id: requestId,
  })
  if (error) {
    if (!previous && ['42501', '22023'].includes(error.code) && storage.getItem(key) === JSON.stringify(recovery)) {
      storage.removeItem(key)
    }
    if (error.status === 401) throw new Error('Your session expired. Sign in again and retry business setup.')
    if (!error.message) throw new Error('The business request could not reach the server. Check your connection and retry.')
    throw new Error('Business setup could not be confirmed. Check the approved details and retry.')
  }
  if (!UUID_PATTERN.test(data)) throw new Error('Business creation returned an invalid store ID.')
  storage.setItem(key, JSON.stringify({ ...recovery, status: 'confirmed', storeId: data }))
  return { ...business, requestId, storeId: data }
}

export { BUSINESS_TYPES }
