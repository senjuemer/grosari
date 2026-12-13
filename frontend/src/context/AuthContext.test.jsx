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
import { saveOfflinePinCredential } from '../services/mobilePinAuth'

const profile = {
  id: 'local-owner',
  storeId: 'local-store',
  storeName: 'Tindahan Local',
  mobileNumber: '+639171234567',
  displayName: 'Maria Cruz',
  storeRole: 'owner',
  role: 'admin',
}

function AuthProbe({ pin = '135790' }) {
  const { user, loading, loginWithPin, logout } = useAuth()
  const [error, setError] = useState('')

  async function login() {
    setError('')
    try {
      await loginWithPin({ mobileNumber: '9171234567', pin })
    } catch (loginError) {
      setError(loginError.message)
    }
  }

  return (
    <main>
      <p>{loading ? 'Checking session' : user ? `${user.role}:${user.storeId}` : 'Signed out'}</p>
      {error && <p role="alert">{error}</p>}
      <button onClick={login}>Mobile PIN sign in</button>
      <button onClick={() => logout()}>Sign out</button>
    </main>
  )
}

describe('local mobile/PIN authentication context', () => {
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
    await saveOfflinePinCredential({ mobileNumber: profile.mobileNumber, pin: '135790', userProfile: profile })
  })

  afterEach(async () => {
    cleanup()
    vi.restoreAllMocks()
    await db.delete()
  })

  it('authenticates with normalized mobile and PIN, persists the local session, and logs out without deleting records', async () => {
    render(<AuthProvider><AuthProbe /></AuthProvider>)
    await screen.findByText('Signed out')

    fireEvent.click(screen.getByRole('button', { name: 'Mobile PIN sign in' }))
    await screen.findByText('admin:local-store')
    expect(JSON.parse(sessionStorage.getItem('grosari:offline-session'))).toMatchObject({
      id: 'local-owner',
      mobileNumber: '+639171234567',
    })
    expect(mockSupabase.auth.getUser).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await screen.findByText('Signed out')
    expect(sessionStorage.getItem('grosari:offline-session')).toBeNull()
    expect(await db.localPinAuth.get('+639171234567')).toMatchObject({ userId: 'local-owner' })
  })

  it('rejects an incorrect PIN without establishing a session', async () => {
    render(<AuthProvider><AuthProbe pin="999999" /></AuthProvider>)
    await screen.findByText('Signed out')

    fireEvent.click(screen.getByRole('button', { name: 'Mobile PIN sign in' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/invalid pin/i)
    expect(screen.getByText('Signed out')).toBeTruthy()
    expect(sessionStorage.getItem('grosari:offline-session')).toBeNull()
  })
})
