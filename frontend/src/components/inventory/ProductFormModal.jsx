import { useEffect, useState } from 'react'
import { Check, ImagePlus, Package, Trash2, X } from 'lucide-react'
import { categories } from '../../data/categories'
import { prepareProductImage } from '../../utils/productImage'
import ImageCropModal from '../common/ImageCropModal'

const baseUnits = ['pc', 'kg', 'liter', 'bottle', 'can', 'pack', 'box', 'bar', 'tube', 'sachet', 'sack', 'case']
const emptyForm = { name: '', description: '', category: 'Snacks', customCategory: '', barcode: '', cost: '', price: '', stock: '0', baseUnit: 'pc', supplier: '', reorderLevel: '', expirationDate: '', image: '', unitName: '', unitFactor: '1', unitPrice: '' }

export default function ProductFormModal({ product, categoryOptions = categories, onClose, onSave }) {
  const [form, setForm] = useState(emptyForm)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [cropFile, setCropFile] = useState(null)
  useEffect(() => { if (!product) { setForm(emptyForm); return } const extra = product.units?.[1]; const configuredReorder = product.reorderLevel !== null && product.reorderLevel !== undefined && Number(product.reorderLevel) > 0 ? String(product.reorderLevel) : ''; setForm({ name: product.name || '', description: product.description || '', category: product.category || 'Snacks', customCategory: '', barcode: product.barcode || product.sku || '', cost: String((product.costCentavos || 0) / 100), price: String((product.units?.[0]?.priceCentavos || 0) / 100), stock: String(product.stockBase || 0), baseUnit: product.baseUnit || 'pc', supplier: product.supplier || '', reorderLevel: configuredReorder, expirationDate: product.expirationDate || '', image: product.imageUrl || product.image_url || product.image || '', unitName: extra?.label || '', unitFactor: String(extra?.factor || 1), unitPrice: extra ? String(extra.priceCentavos / 100) : '' }) }, [product])
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }))
  const upload = async (event) => {
    const input = event.currentTarget
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    setError('')
    if (file.type && !file.type.startsWith('image/')) {
      setError('Choose an image file.')
      return
    }
    if (file.size > 12 * 1024 * 1024) {
      setError('Choose an image smaller than 12 MB.')
      return
    }
    setCropFile(file)
  }
  const confirmProductCrop = async ({ file: croppedFile, dataUrl }) => {
    setCropFile(null)
    if (!croppedFile && !dataUrl) return
    setError('')
    setUploading(true)
    try {
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        set('image', dataUrl)
      } else {
        set('image', await prepareProductImage(croppedFile))
      }
    } catch (err) {
      setError(err.message || 'Could not read the selected image.')
    } finally {
      setUploading(false)
    }
  }
  const submit = async (event) => { event.preventDefault(); setError(''); if (uploading) return setError('Wait for the product image to finish processing.'); if (!form.name.trim()) return setError('Product name is required.'); if (form.category === 'Others' && !form.customCategory.trim()) return setError('Enter a name for the new category.'); if (form.cost === '') return setError('Original purchase cost is required.'); if (Number(form.price) <= 0) return setError('Selling price must be greater than zero.'); if (Number(form.cost) < 0 || Number(form.stock) < 0 || (form.reorderLevel !== '' && Number(form.reorderLevel) < 0)) return setError('Cost, stock, and reorder level cannot be negative.'); if (form.unitName.trim() && (Number(form.unitFactor) <= 0 || Number(form.unitPrice) <= 0)) return setError('Complete the additional unit conversion and price.'); setSaving(true); try { await onSave(form) } catch (err) { setError(err.message); setSaving(false) } }
  return <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/45 backdrop-blur-sm sm:items-center sm:p-5"><form onSubmit={submit} className="flex max-h-[94dvh] w-full max-w-4xl flex-col rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl"><div className="flex items-center justify-between border-b border-slate-200 px-5 py-5 sm:px-8"><div><p className="text-xs font-bold uppercase tracking-wider text-sari-700">Product details</p><h2 className="text-2xl font-black">{product ? 'Edit product' : 'Add new product'}</h2></div><button type="button" onClick={onClose} className="rounded-xl bg-slate-100 p-2 text-slate-500"><X/></button></div>
    <div className="overflow-y-auto px-5 py-5 sm:px-8"><div className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-center"><label htmlFor="product-image" className="grid h-24 w-24 shrink-0 cursor-pointer touch-manipulation place-items-center overflow-hidden rounded-2xl border border-dashed border-emerald-200 bg-emerald-50 text-sari-700">{uploading ? <span className="text-xs font-bold">Preparing…</span> : form.image ? <img src={form.image} alt="Product preview" className="h-full w-full object-cover"/> : <ImagePlus size={28}/>}</label><div><label htmlFor="product-image" className="cursor-pointer touch-manipulation text-sm font-bold text-sari-700">{uploading ? 'Preparing image…' : 'Choose product image'}</label><p className="mt-1 text-xs text-slate-400">Use a photo or image from your device · up to 12 MB; resized for local storage</p>{form.image && <button type="button" onClick={() => set('image', '')} className="mt-2 flex items-center gap-1 text-xs font-bold text-rose-600"><Trash2 size={14}/>Remove image</button>}<input id="product-image" type="file" accept="image/*" onChange={upload} className="sr-only"/></div></div>
      <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2"><Field label="Product name" required><input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Premium Sinandomeng Rice"/></Field><Field label="Brand / description"><input value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="Brand, size, or variant"/></Field><Field label="Category"><select value={form.category} onChange={(e) => set('category', e.target.value)}>{categoryOptions.filter((item) => item !== 'All Products').map((item) => <option key={item}>{item}</option>)}</select>{form.category === 'Others' && <input value={form.customCategory} onChange={(e) => set('customCategory', e.target.value)} className="mt-2 w-full rounded-xl border border-slate-200 px-4 py-3 font-normal outline-none focus:border-sari-600" placeholder="Enter a new category name"/>}</Field><Field label="Barcode / SKU"><input value={form.barcode} onChange={(e) => set('barcode', e.target.value)} placeholder="Auto-generated if blank"/></Field><Field label="Original / purchase cost (₱)" required><input type="number" inputMode="decimal" min="0" step="0.01" value={form.cost} onChange={(e) => set('cost', e.target.value)} placeholder="0.00"/></Field><Field label="Selling price (₱)" required><input type="number" inputMode="decimal" min="0.01" step="0.01" value={form.price} onChange={(e) => set('price', e.target.value)} placeholder="0.00"/></Field>{product ? <div className="rounded-xl bg-slate-50 p-3"><p className="text-sm font-bold text-slate-700">Current stock</p><p className="mt-1 text-lg font-black">{product.stockBase} {product.baseUnit}</p><p className="mt-1 text-xs text-slate-500">Use “Add stock” after saving to record new deliveries.</p></div> : <Field label="Beginning stock"><input type="number" inputMode="decimal" min="0" step="0.001" value={form.stock} onChange={(e) => set('stock', e.target.value)}/></Field>}<Field label="Base selling unit"><select value={form.baseUnit} onChange={(e) => set('baseUnit', e.target.value)}>{baseUnits.map((item) => <option key={item}>{item}</option>)}</select>{form.baseUnit === 'kg' && <span className="mt-2 block text-xs font-normal text-slate-500">Sell by weight, including fractional amounts such as 1.5 kg.</span>}{form.baseUnit === 'liter' && <span className="mt-2 block text-xs font-normal text-slate-500">Sell partial volumes such as 0.25 L (¼ L) or 0.5 L (½ L).</span>}</Field><Field label="Supplier"><input value={form.supplier} onChange={(e) => set('supplier', e.target.value)} placeholder="e.g. Puregold Wholesale"/></Field><Field label="Low-stock alert threshold (optional)"><input type="number" min="0" step="0.001" value={form.reorderLevel} onChange={(e) => set('reorderLevel', e.target.value)} placeholder="Not configured"/><span className="mt-1 block text-xs font-normal text-slate-500">Leave blank if not configured. Products still show Out of stock at 0.</span></Field><Field label="Expiration date"><input type="date" value={form.expirationDate} onChange={(e) => set('expirationDate', e.target.value)}/></Field></div>
      <div className="my-7 border-t border-slate-200"/><div className="flex items-start gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-sari-50 text-sari-700"><Package size={20}/></span><div><h3 className="font-black">Additional selling unit <span className="font-normal text-slate-400">(optional)</span></h3><p className="mt-1 text-xs text-slate-500">Configure a pack, tie, sack, box, or case with its own price and automatic base-stock conversion.</p></div></div><div className="mt-5 grid gap-x-6 gap-y-5 sm:grid-cols-2"><Field label="Unit name"><input value={form.unitName} onChange={(e) => set('unitName', e.target.value)} placeholder="e.g. tie of 12"/></Field><Field label="Equivalent base units"><input type="number" min="0.001" step="0.001" value={form.unitFactor} onChange={(e) => set('unitFactor', e.target.value)}/></Field><Field label="Package / wholesale price (₱)"><input type="number" min="0" step="0.01" value={form.unitPrice} onChange={(e) => set('unitPrice', e.target.value)} placeholder="0.00"/></Field></div>{error && <p className="mt-5 rounded-xl bg-rose-50 p-3 text-sm font-bold text-rose-700">{error}</p>}</div>
    <div className="flex shrink-0 justify-end gap-3 border-t border-slate-200 px-5 pt-4 pb-[calc(env(safe-area-inset-bottom)+1rem)] sm:px-8 sm:pb-4"><button type="button" onClick={onClose} className="rounded-xl border border-slate-200 px-5 py-3 text-sm font-bold text-slate-600">Cancel</button><button disabled={saving || uploading} className="flex items-center gap-2 rounded-xl bg-sari-700 px-5 py-3 text-sm font-bold text-white disabled:opacity-60"><Check size={18}/>{uploading ? 'Preparing image…' : saving ? 'Saving…' : product ? 'Save changes' : 'Add product'}</button></div>
  </form>
    <ImageCropModal
      open={Boolean(cropFile)}
      file={cropFile}
      mode="product"
      title="Crop product image"
      outputSize={640}
      onCancel={() => setCropFile(null)}
      onConfirm={confirmProductCrop}
    />
  </div>
}

function Field({ label, required, children }) { return <label className="block text-sm font-bold text-slate-700">{label}{required && <span className="text-rose-500"> *</span>}<span className="mt-2 block [&>input]:min-h-11 [&>input]:w-full [&>input]:rounded-xl [&>input]:border [&>input]:border-slate-200 [&>input]:px-4 [&>input]:py-2.5 [&>input]:text-base [&>input]:font-normal [&>input]:outline-none [&>input:focus]:border-sari-600 [&>input]:sm:text-sm [&>select]:min-h-11 [&>select]:w-full [&>select]:rounded-xl [&>select]:border [&>select]:border-slate-200 [&>select]:bg-white [&>select]:px-4 [&>select]:py-2.5 [&>select]:text-base [&>select]:font-normal [&>select]:outline-none [&>select]:sm:text-sm">{children}</span></label> }
