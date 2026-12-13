import { createClient } from '@supabase/supabase-js'

export function isLocalOnlyMode(env = import.meta.env) {
  return String(env?.VITE_LOCAL_ONLY || '').trim() === 'true'
}

function createLocalSupabaseStub() {
  const localError = (message) => ({ code: 'LOCAL_ONLY_MODE', message })
  const disabledResult = (message = 'Cloud database connections are temporarily disabled in local development mode.') =>
    Promise.resolve({ data: null, error: localError(message) })

  const createQueryStub = () => {
    const builder = {
      select: () => builder,
      insert: () => builder,
      update: () => builder,
      upsert: () => builder,
      delete: () => builder,
      eq: () => builder,
      neq: () => builder,
      is: () => builder,
      in: () => builder,
      gt: () => builder,
      gte: () => builder,
      lt: () => builder,
      lte: () => builder,
      order: () => builder,
      limit: () => builder,
      range: () => builder,
      single: () => disabledResult(),
      maybeSingle: () => disabledResult(),
      then: (resolve, reject) => disabledResult().then(resolve, reject),
    }
    return builder
  }

  return {
    isLocalStub: true,
    supabaseUrl: '',
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: async () => ({ data: { user: null }, error: { status: 401, message: 'Auth session missing!' } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => ({ error: null }),
    },
    rpc: () => disabledResult(),
    from: () => createQueryStub(),
    storage: {
      from: () => ({
        upload: () => disabledResult('Cloud storage is disabled in local development mode.'),
        download: () => disabledResult('Cloud storage is disabled in local development mode.'),
        createSignedUrl: () => disabledResult('Cloud storage is disabled in local development mode.'),
        remove: () => disabledResult('Cloud storage is disabled in local development mode.'),
        list: () => disabledResult('Cloud storage is disabled in local development mode.'),
      }),
    },
    channel: () => {
      const ch = {
        on: () => ch,
        subscribe: () => ch,
      }
      return ch
    },
    removeChannel: async () => 'ok',
  }
}

function buildSupabaseClient() {
  if (isLocalOnlyMode()) {
    return createLocalSupabaseStub()
  }

  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim()
  const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()

  if (!supabaseUrl) {
    throw new Error('Missing VITE_SUPABASE_URL. Set it in frontend/.env.local.')
  }

  if (!supabasePublishableKey || supabasePublishableKey === 'your_publishable_key_here') {
    throw new Error('Missing VITE_SUPABASE_PUBLISHABLE_KEY. Set your publishable key in frontend/.env.local.')
  }

  return createClient(supabaseUrl, supabasePublishableKey)
}

export const supabase = buildSupabaseClient()
