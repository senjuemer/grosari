import { useState } from 'react'
import { PackagePlus, X } from 'lucide-react'

export default function StockInModal({ product, onClose, onSave }) {
  const [quantity, setQuantity] = useState('1')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const submit = async (event) => {
    event.preventDefault()
    const value = Number(quantity)
    if (!Number.isFinite(value) || value <= 0) {
      setError('Enter a quantity greater than zero.')
      return
    }
    setError('')
    setSaving(true)
    try {
      await onSave(value, note)
    } catch (cause) {
      setError(cause.message || 'Could not add stock. Try again.')
    } finally {
      setSaving(false)
    }
  }
  return <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 sm:items-center sm:p-4"><form onSubmit={submit} className="w-full max-w-md rounded-t-3xl bg-white p-5 pb-[calc(env(safe-area-inset-bottom)+1rem)] shadow-2xl sm:rounded-3xl sm:pb-5"><div className="flex items-start justify-between"><div><p className="text-xs font-extrabold uppercase tracking-wider text-amber-700">Inventory adjustment</p><h2 className="text-xl font-black text-slate-950">Stock in: {product.name}</h2></div><button type="button" onClick={onClose} className="rounded-xl bg-slate-100 p-2 text-slate-500"><X/></button></div><label className="mt-5 block text-sm font-bold text-slate-700">Quantity ({product.baseUnit})<input autoFocus type="number" min="0.001" step="0.001" value={quantity} onChange={(e) => setQuantity(e.target.value)} className="mt-2 min-h-11 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-base font-normal tabular-nums outline-none focus:border-sari-600 sm:text-sm"/></label><label className="mt-4 block text-sm font-bold text-slate-700">Reference / note<input value={note} onChange={(e) => setNote(e.target.value)} className="mt-2 min-h-11 w-full rounded-xl border border-slate-200 px-4 py-2.5 text-base font-normal outline-none focus:border-sari-600 sm:text-sm" placeholder="Delivery receipt or supplier note"/></label>{error && <p role="alert" className="mt-3 text-sm font-bold text-rose-600">{error}</p>}<button disabled={saving} className="mt-6 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-amber-400 py-3 font-extrabold text-slate-950 shadow-sm hover:bg-amber-500 disabled:opacity-50"><PackagePlus size={18}/>{saving ? 'Adding stock…' : 'Add stock'}</button></form></div>
}
