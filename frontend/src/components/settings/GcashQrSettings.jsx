import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, LoaderCircle, QrCode, Save, Trash2, Upload } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import {
  deleteStoreGcashQr,
  saveStoreGcashQr,
  useStoreGcashQr,
  validateGcashQrFile,
  validateQrImageReadable,
} from '../../services/gcashQrStorage'
import ImageCropModal from '../common/ImageCropModal'

export default function GcashQrSettings() {
  const { user } = useAuth()
  const qrSettings = useStoreGcashQr(user)

  const [accountName, setAccountName] = useState('')
  const [pendingFile, setPendingFile] = useState(null)
  const [cropFile, setCropFile] = useState(null)
  const [previewUrl, setPreviewUrl] = useState('')
  const [qrWarning, setQrWarning] = useState('')
  const [forceUnreadable, setForceUnreadable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!pendingFile) {
      setAccountName((prev) => prev || qrSettings.accountName || '')
      setPreviewUrl(qrSettings.qrUrl || '')
    }
  }, [qrSettings.accountName, qrSettings.qrUrl, pendingFile])

  async function handleFileSelect(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setError('')
    setNotice('')
    setQrWarning('')
    setForceUnreadable(false)
    try {
      const mime = String(file.type || '').toLowerCase()
      if (!['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(mime)) {
        throw new Error('Only PNG, JPEG, or WebP QR images are allowed.')
      }
      if (Number(file.size || 0) <= 0 || Number(file.size || 0) > 15 * 1024 * 1024) {
        throw new Error('GCash QR source image must be 15 MB or smaller.')
      }
      setCropFile(file)
    } catch (err) {
      setError(err.message || 'Invalid GCash QR image.')
    }
  }

  async function handleCroppedQrConfirm({ file: croppedFile, dataUrl }) {
    setCropFile(null)
    if (!croppedFile) return
    setError('')
    setNotice('')
    setQrWarning('')
    setForceUnreadable(false)
    try {
      validateGcashQrFile(croppedFile)
      const qrCheck = await validateQrImageReadable(croppedFile)
      setPendingFile(croppedFile)
      if (dataUrl) setPreviewUrl(dataUrl)
      if (!qrCheck.readable) {
        setQrWarning(qrCheck.warning || 'Could not detect a readable QR code in this image.')
      }
    } catch (err) {
      setError(err.message || 'Invalid GCash QR image.')
    }
  }

  async function handleSave(event) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (!accountName.trim()) {
      setError('GCash Account Name is required.')
      return
    }
    setBusy(true)
    try {
      const saved = await saveStoreGcashQr({
        user,
        accountName: accountName.trim(),
        file: pendingFile,
        previousQrPath: qrSettings.qrPath,
        allowUnverifiedQr: forceUnreadable,
      })
      setPendingFile(null)
      setQrWarning('')
      setForceUnreadable(false)
      setPreviewUrl(saved.qrUrl || previewUrl)
      setNotice('Store GCash QR settings saved.')
      await qrSettings.refresh()
    } catch (err) {
      if (err.code === 'UNREADABLE_QR') {
        setQrWarning(err.message)
      }
      setError(err.message || 'Unable to save GCash QR settings.')
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete() {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await deleteStoreGcashQr({
        user,
        qrPath: qrSettings.qrPath,
      })
      setPendingFile(null)
      setPreviewUrl('')
      setQrWarning('')
      setForceUnreadable(false)
      setNotice('Store GCash QR deleted.')
      await qrSettings.refresh()
    } catch (err) {
      setError(err.message || 'Unable to delete store GCash QR.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 lg:p-7" aria-labelledby="gcash-qr-settings-title">
      <div className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-sari-50 text-sari-700">
          <QrCode size={21} />
        </span>
        <div>
          <h2 id="gcash-qr-settings-title" className="text-xl font-black text-slate-900">
            GCash Payment Settings
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            Save your account name and QR image locally for checkout. Payments are recorded manually and are not automatically verified.
          </p>
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
          <CheckCircle2 size={16} className="shrink-0" />
          <span>{notice}</span>
        </p>
      )}

      {qrWarning && (
        <div role="alert" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900">
          <div className="flex items-start gap-2">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-700" />
            <div className="flex-1">
              <p className="font-bold">{qrWarning}</p>
              <label className="mt-2 inline-flex cursor-pointer items-center gap-2 font-semibold text-amber-950">
                <input
                  type="checkbox"
                  checked={forceUnreadable}
                  onChange={(e) => setForceUnreadable(e.target.checked)}
                />
                <span>Use this image anyway (override QR scan check)</span>
              </label>
            </div>
          </div>
        </div>
      )}

      <form onSubmit={handleSave} className="mt-5 grid gap-5 sm:grid-cols-[210px_1fr] sm:items-start">
        <div className="flex flex-col items-center rounded-2xl border border-sari-200 bg-gradient-to-b from-sari-50 to-white p-4 shadow-sm">
          <span className="mb-2 rounded-full bg-sari-700 px-3 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-white">
            Scan to Pay
          </span>
          {previewUrl ? (
            <img
              src={previewUrl}
              alt="Store GCash QR Preview"
              className="h-40 w-40 rounded-xl border border-slate-200 bg-white object-contain p-1.5"
            />
          ) : (
            <div className="grid h-40 w-40 place-items-center rounded-xl border border-dashed border-slate-300 bg-white text-center text-xs text-slate-400">
              <div>
                <QrCode size={32} className="mx-auto mb-1 text-slate-300" />
                <span>No QR uploaded</span>
              </div>
            </div>
          )}

          <label className="mt-3 inline-flex min-h-10 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-extrabold text-amber-950 hover:bg-amber-100">
            <Upload size={14} />
            <span>{previewUrl ? 'Replace QR' : 'Upload QR Code'}</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={busy}
              onChange={handleFileSelect}
              className="hidden"
            />
          </label>
        </div>

        <div className="space-y-4">
          <label className="block text-sm font-bold text-slate-800">
            GCash Account Name <span className="text-rose-600">*</span>
            <input
              type="text"
              required
              maxLength={120}
              value={accountName}
              onChange={(e) => setAccountName(e.target.value)}
              placeholder="e.g. ELENA SANTOS / NANAY NENA STORE"
              className="mt-2 min-h-12 w-full rounded-xl border border-slate-200 px-4 text-base font-normal outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 sm:text-sm"
            />
          </label>

          <p className="text-xs text-slate-500">
            Accepted files: PNG, JPEG, or WebP up to 2 MB. Uploaded QR codes are validated for readability before saving.
          </p>

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-2 rounded-xl bg-sari-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-sari-800 disabled:opacity-60"
            >
              {busy ? <LoaderCircle size={16} className="animate-spin" /> : <Save size={16} />}
              <span>{busy ? 'Saving…' : 'Save GCash settings'}</span>
            </button>

            {(qrSettings.qrPath || qrSettings.qrUrl) && (
              <button
                type="button"
                disabled={busy}
                onClick={handleDelete}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-60"
              >
                <Trash2 size={16} />
                <span>Remove QR image</span>
              </button>
            )}
          </div>
        </div>
      </form>

      <ImageCropModal
        open={Boolean(cropFile)}
        file={cropFile}
        mode="qr"
        title="Crop & adjust GCash QR"
        outputSize={640}
        outputType="image/png"
        onCancel={() => setCropFile(null)}
        onConfirm={handleCroppedQrConfirm}
      />
    </section>
  )
}
