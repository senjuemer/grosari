// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockSupabase } = vi.hoisted(() => ({
  mockSupabase: {
    isLocalStub: true,
    auth: {
      getUser: vi.fn(),
      onAuthStateChange: vi.fn(),
      signOut: vi.fn(),
    },
  },
}))

vi.mock('../services/supabase', () => ({
  isLocalOnlyMode: () => true,
  supabase: mockSupabase,
}))

import { AuthProvider, useAuth } from './AuthContext'
import { db } from '../database/localDb'
import { saveOfflineUserCredential } from '../services/mobilePinAuth'

const profile = {
  id: 'local-owner',
  storeId: 'local-store',
  storeName: 'Tindahan Local',
  username: 'mariacru1',
  firstName: 'Maria',
  lastName: 'Cruz',
  displayName: 'Maria Cruz',
  storeRole: 'owner',
  role: 'admin',
}

function AuthProbe({ password = 'StorePass1' }) {
  const { user, loading, loginWithPassword, logout } = useAuth()
  const [error, setError] = useState('')

  async function login() {
    setError('')
    try {
      await loginWithPassword({ username: '  MariaCru1 ', password })
    } catch (loginError) {
      setError(loginError.message)
    }
  }

  return (
    <main>
      <p>{loading ? 'Checking session' : user ? `${user.role}:${user.storeId}` : 'Signed out'}</p>
      {error && <p role="alert">{error}</p>}
      <button onClick={login}>Sign in</button>
      <button onClick={() => logout()}>Sign out</button>
    </main>
  )
}

describe('local username/password authentication context', () => {
  beforeEach(async () => {
    localStorage.clear()
    sessionStorage.clear()
    vi.clearAllMocks()
    mockSupabase.auth.getUser.mockResolvedValue({
      data: { user: null },
      error: { status: 401, message: 'Auth session missing' },
    })
    mockSupabase.auth.onAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    })
    mockSupabase.auth.signOut.mockResolvedValue({ error: null })
    await db.delete()
    await db.open()
    await saveOfflineUserCredential({ username: profile.username, password: 'StorePass1', userProfile: profile })
  })

  afterEach(async () => {
    cleanup()
    vi.restoreAllMocks()
    await db.delete()
  })

  it('authenticates with normalized username and password, persists the local session, and logs out without deleting records', async () => {
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await screen.findByText('Signed out')

    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByText('admin:local-store')
    expect(JSON.parse(sessionStorage.getItem('grosari:offline-session'))).toMatchObject({
      id: 'local-owner',
      username: 'mariacru1',
    })
    expect(mockSupabase.auth.getUser).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await screen.findByText('Signed out')
    expect(sessionStorage.getItem('grosari:offline-session')).toBeNull()
    expect(await db.localUserAuth.get('mariacru1')).toMatchObject({ userId: 'local-owner' })
  })

  it('rejects an incorrect password without establishing a session', async () => {
    render(<AuthProvider><AuthProbe password="WrongPass9" /></AuthProvider>)
    await screen.findByText('Signed out')

    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Invalid username or password/i)
    expect(screen.getByText('Signed out')).toBeTruthy()
    expect(sessionStorage.getItem('grosari:offline-session')).toBeNull()
  })
})
