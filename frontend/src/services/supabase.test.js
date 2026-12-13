import { afterEach, describe, expect, it, vi } from 'vitest'

const projectUrl = 'https://zmndxnbuzqjxusiskyul.supabase.co'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('shared Supabase client', () => {
  it('uses the base project URL from environment variables', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    vi.stubEnv('VITE_SUPABASE_URL', projectUrl)
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'test-publishable-key')

    const { supabase } = await import('./supabase.js')

    expect(supabase.supabaseUrl).toBe(projectUrl)
  })

  it('rejects the unconfigured publishable-key placeholder', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'false')
    vi.stubEnv('VITE_SUPABASE_URL', projectUrl)
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'your_publishable_key_here')

    await expect(import('./supabase.js')).rejects.toThrow('Missing VITE_SUPABASE_PUBLISHABLE_KEY.')
  })

  it('provides a safe offline stub without Supabase keys when VITE_LOCAL_ONLY=true', async () => {
    vi.stubEnv('VITE_LOCAL_ONLY', 'true')
    vi.stubEnv('VITE_SUPABASE_URL', '')
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', '')

    const { isLocalOnlyMode, supabase } = await import('./supabase.js')

    expect(isLocalOnlyMode()).toBe(true)
    expect(supabase.isLocalStub).toBe(true)
    await expect(supabase.auth.getSession()).resolves.toEqual({ data: { session: null }, error: null })
    expect(supabase.auth.signInWithPassword).toBeUndefined()
    expect(supabase.auth.signUp).toBeUndefined()
    expect(supabase.auth.resetPasswordForEmail).toBeUndefined()
    await expect(supabase.rpc('any_rpc')).resolves.toMatchObject({ data: null, error: { code: 'LOCAL_ONLY_MODE' } })
  })
})
