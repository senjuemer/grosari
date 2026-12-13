// @vitest-environment jsdom
import process from 'node:process'
import { expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { createClient } from '@supabase/supabase-js'
import { AuthProvider, useAuth } from '../src/context/AuthContext'
import { ProtectedRoute } from '../src/components/auth/ProtectedRoute'
import Dashboard from '../src/pages/Dashboard'
import Onboarding from '../src/pages/Onboarding'

const fixture = JSON.parse(process.env.GROSARI_LOCAL_FIXTURE || 'null')
let client
vi.mock('../src/services/supabase', () => ({ get supabase() { return client } }))

it.skipIf(!fixture)('creates one business through React, resolves concurrent retries and loads the Owner dashboard route', async () => {
  for (const url of [fixture.auth, fixture.rest]) expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  const concurrent = []
  client = createClient(fixture.rest, 'fixture-publishable', {
    auth: { autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (input, init) => {
      const url = new URL(input)
      expect(url.origin).toBe(fixture.rest)
      const auth = url.pathname.startsWith('/auth/v1/')
      const target = (auth ? fixture.auth : fixture.rest) + url.pathname.slice(8) + url.search
      if (url.pathname.endsWith('/rpc/create_store_with_details') || url.pathname.endsWith('/rpc/initialize_first_business')) {
        const responses = await Promise.all([fetch(target, init), fetch(target, init)])
        for (const res of responses) concurrent.push([res.status, await res.clone().json()])
        return responses[0]
      }
      return fetch(target, init)
    } },
  })
  expect((await client.auth.signInWithPassword(fixture.creds)).error).toBeNull()
  function Destination() {
    const { user } = useAuth()
    return <><p>{user.storeRole} dashboard for {user.storeName}</p><Dashboard/></>
  }
  try {
    render(<MemoryRouter initialEntries={['/onboarding']}><AuthProvider><Routes><Route element={<ProtectedRoute/>}>
      <Route path="/onboarding" element={<Onboarding/>}/><Route path="/dashboard" element={<Destination/>}/>
    </Route></Routes></AuthProvider></MemoryRouter>)
    const submit = await screen.findByRole('button', { name: /create business/i })
    await waitFor(() => expect(submit.disabled).toBe(false))
    fireEvent.change(screen.getByLabelText('Business name'), { target: { value: 'Fixture Shop' } })
    fireEvent.change(screen.getByLabelText('Business type'), { target: { value: 'Grocery' } })
    fireEvent.click(submit)
    await screen.findByText('owner dashboard for Fixture Shop')
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeTruthy()
    expect(concurrent).toHaveLength(2)
    expect(concurrent[0][0]).toBe(200)
    expect(concurrent[1]).toEqual(concurrent[0])
  } finally { cleanup(); await client.auth.signOut({ scope:'local' }) }
})


