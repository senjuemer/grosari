import { useCallback, useEffect, useMemo, useState } from 'react'
import { Clock3, Play, Save, Trash2, X } from 'lucide-react'
import { db, getScopedRecords } from '../../database/localDb'
import { useAuth } from '../../context/AuthContext'
import { getLocalScope, scopedFields } from '../../database/localScope'
import { formatPeso } from '../../utils/currency'
import { lineSubtotal } from '../../utils/units'
import { createUuid } from '../../utils/uuid'
import { validateCartAgainstCatalog } from '../../services/stockValidation'

export default function HeldSales({ open, cart, products = [], onClose, onHold, onResume }) {
  const { user } = useAuth()
  const scope = useMemo(() => getLocalScope(user), [user])
  const [held, setHeld] = useState([])
  const [name, setName] = useState('Walk-in customer')
  const load = useCallback(async () => setHeld((await getScopedRecords('heldCarts', scope)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))), [scope])
  useEffect(() => { if (open) load() }, [open, load])
  if (!open) return null
  const save = async () => { if (!cart.items.length) return; const record = { ...scopedFields(scope), id: createUuid(), createdAt: new Date().toISOString(), customerName: name.trim() || 'Walk-in customer', cart }; await db.heldCarts.add(record); onHold(); await load() }
  const resume = async (sale) => { if (cart.items.length && !window.confirm('Replace the current cart with this held sale?')) return; const current = await db.heldCarts.get(sale.id); if (current?.scopeKey !== scope.scopeKey) throw new Error('This held sale is not available in the active account.'); await db.heldCarts.delete(sale.id); onResume(sale.cart) }
  const remove = async (id) => { if (!window.confirm('Delete this held sale?')) return; const current = await db.heldCarts.get(id); if (current?.scopeKey !== scope.scopeKey) throw new Error('This held sale is not available in the active account.'); await db.heldCarts.delete(id); await load() }
  return <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 sm:items-center sm:p-4"><section className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 pb-[calc(env(safe-area-inset-bottom)+1rem)] shadow-2xl sm:rounded-3xl sm:pb-5"><div className="flex items-start justify-between"><div><p className="text-xs font-bold uppercase tracking-wider text-sari-700">Saved locally</p><h2 className="text-xl font-black">Held sales</h2></div><button onClick={onClose} className="rounded-xl bg-slate-100 p-2"><X/></button></div>
    <div className="mt-5 rounded-2xl bg-slate-50 p-4"><p className="mb-2 text-sm font-bold">Hold current cart</p><div className="flex gap-2"><input value={name} onChange={(e) => setName(e.target.value)} className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-sari-600" placeholder="Customer name"/><button disabled={!cart.items.length} onClick={save} className="flex items-center gap-2 rounded-xl bg-sari-700 px-4 text-sm font-bold text-white disabled:bg-slate-300"><Save size={16}/>Hold</button></div></div>
    <div className="mt-5 space-y-3">{held.length === 0 && <div className="py-10 text-center text-slate-500"><Clock3 className="mx-auto mb-2 text-slate-300"/><p className="font-semibold">No held sales</p></div>}{held.map((sale) => { const total = sale.cart.items.reduce((sum, item) => sum + lineSubtotal(item), 0); const stockCheck = products.length ? validateCartAgainstCatalog(sale.cart, products) : { valid: true, issues: [] }; return <article key={sale.id} className="flex items-center gap-3 rounded-2xl border border-slate-200 p-3"><span className="grid h-10 w-10 place-items-center rounded-xl bg-amber-50 text-amber-700"><Clock3 size={19}/></span><div className="min-w-0 flex-1"><p className="truncate text-sm font-bold">{sale.customerName}</p><p className="text-xs text-slate-500">{sale.cart.items.length} lines · {formatPeso(total)} · {new Date(sale.createdAt).toLocaleString('en-PH')}</p>{!stockCheck.valid && <p className="mt-0.5 text-[11px] font-semibold text-rose-600">{stockCheck.issues[0]?.message}</p>}</div><button onClick={() => resume(sale)} className="rounded-lg bg-sari-50 p-2 text-sari-700" title="Resume sale"><Play size={17}/></button><button onClick={() => remove(sale.id)} className="rounded-lg p-2 text-rose-600" title="Delete held sale"><Trash2 size={17}/></button></article> })}</div>
  </section></div>
}
