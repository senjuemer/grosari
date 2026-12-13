const EXPECTED_TEST_URL = 'https://vxwhzjvgeymgvzmfpgyg.supabase.co'
const PRODUCT_COLUMNS = 'id,store_id,category_id,name,description,image_path,updated_at,archived_at'

function developmentFlag() {
  return import.meta.env.DEV === true && import.meta.env.VITE_PHASE5D_PRODUCT_READ_HARNESS === 'true'
}

function result(status, rowCount, accountRole, outcome) {
  return Object.freeze({ status, rowCount, accountRole, result: outcome })
}

function safeStatus(error) {
  return Number.isInteger(error?.status) ? error.status : 0
}

export function createPhase5DProductReadHarness({
  supabaseClient,
  getConfiguredUrl = () => import.meta.env.VITE_SUPABASE_URL,
  getClientUrl = () => supabaseClient?.supabaseUrl,
  confirmRequest,
} = {}) {
  if (!supabaseClient?.auth?.getUser || typeof supabaseClient.from !== 'function') {
    throw new TypeError('An existing authenticated Supabase client is required.')
  }

  let enabled = true
  let running = false

  async function run() {
    if (!enabled || !developmentFlag()) return result(0, 0, null, 'NOT_TESTED')
    if (running) return result(0, 0, null, 'NOT_TESTED')
    if (getConfiguredUrl() !== EXPECTED_TEST_URL || getClientUrl() !== EXPECTED_TEST_URL) return result(0, 0, null, 'FAIL')
    running = true
    try {
      let confirmed
      try {
        confirmed = typeof confirmRequest === 'function' && await confirmRequest()
      } catch {
        return result(0, 0, null, 'FAIL')
      }
      if (confirmed !== true) return result(0, 0, null, 'NOT_TESTED')

      let authResult
      try {
        authResult = await supabaseClient.auth.getUser()
      } catch {
        return result(0, 0, null, 'FAIL')
      }
      const authUser = authResult?.data?.user
      if (authResult?.error || !authUser?.id) return result(safeStatus(authResult?.error), 0, null, 'FAIL')

      const membershipResult = await supabaseClient
        .from('store_memberships')
        .select('store_id,role,status')
        .eq('user_id', authUser.id)
        .eq('status', 'active')
      if (membershipResult?.error) return result(safeStatus(membershipResult.error), 0, null, 'FAIL')
      const memberships = membershipResult?.data
      if (!Array.isArray(memberships) || memberships.length !== 1) return result(200, 0, null, 'NOT_TESTED')
      const membership = memberships[0]
      if (membership.status !== 'active' || !['owner', 'cashier'].includes(membership.role) || typeof membership.store_id !== 'string') {
        return result(200, 0, null, 'NOT_TESTED')
      }

      const storeResult = await supabaseClient
        .from('stores')
        .select('id,status')
        .eq('id', membership.store_id)
        .eq('status', 'active')
      if (storeResult?.error) return result(safeStatus(storeResult.error), 0, membership.role, 'FAIL')
      if (!Array.isArray(storeResult?.data) || storeResult.data.length !== 1) return result(200, 0, membership.role, 'NOT_TESTED')

      const productResult = await supabaseClient
        .from('products')
        .select(PRODUCT_COLUMNS)
        .eq('store_id', membership.store_id)
        .is('archived_at', null)
      if (productResult?.error) return result(safeStatus(productResult.error), 0, membership.role, 'FAIL')
      if (!Array.isArray(productResult?.data)) return result(200, 0, membership.role, 'FAIL')

      const outOfScope = productResult.data.some((row) => row?.store_id !== membership.store_id || row?.archived_at !== null)
      if (outOfScope) return result(200, 0, membership.role, 'FAIL')
      if (productResult.data.length === 0) return result(200, 0, membership.role, 'NOT_TESTED')
      return result(200, productResult.data.length, membership.role, 'PASS')
    } catch {
      return result(0, 0, null, 'FAIL')
    } finally {
      running = false
    }
  }

  return Object.freeze({
    isEnabled: () => enabled && developmentFlag(),
    run,
    // Disable prevents future dispatches; it does not cancel an already
    // dispatched request because no AbortController is owned by this module.
    disable: () => { enabled = false },
  })
}

export { EXPECTED_TEST_URL, PRODUCT_COLUMNS }
