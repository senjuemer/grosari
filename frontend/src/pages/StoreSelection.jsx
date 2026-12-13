import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'

export default function StoreSelection() {
  const { user, selectStore, logout } = useAuth()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function choose(storeId) {
    setBusy(true); setError('')
    try { await selectStore(storeId); navigate('/pos', { replace: true }) }
    catch { setError('Store access could not be verified. Refresh your session and retry.') }
    finally { setBusy(false) }
  }
  return <main className="mx-auto max-w-xl space-y-5 p-8"><h1 className="text-2xl font-black">Choose your store</h1><p>Each store has separate inventory, carts and pending sales.</p>{error && <p role="alert">{error}</p>}
    {(user?.memberships || []).map(store => <button key={store.storeId} disabled={busy} onClick={() => choose(store.storeId)} className="block w-full rounded-xl border bg-white p-4 text-left"><strong>{store.storeName}</strong><span className="ml-3">{store.storeRole}</span></button>)}
    <button onClick={logout}>Sign out</button>
  </main>
}
