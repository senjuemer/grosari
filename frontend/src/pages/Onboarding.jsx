import { useCallback, useEffect, useRef } from 'react'
import { Building2, LoaderCircle, LogOut, MapPin, Phone, RefreshCw, Store } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { formatFullName } from '../utils/name'
import { getPhMobileMaxLength, sanitizePhMobileInput, validatePhMobileInput } from '../utils/phMobile'
import { BUSINESS_TYPES, createBusiness, getBusinessRecovery, getFirstBusinessRequest } from '../services/businessCreation'
import { useAccountState } from '../hooks/useAccountState'

export default function Onboarding() {
  const { user, logout, refreshSession } = useAuth()
  const navigate = useNavigate()
  const [form, setForm] = useAccountState({ name: '', type: BUSINESS_TYPES[0], address: '', contact: '' }, user)
  const [error, setError] = useAccountState('', user)
  const [contactError, setContactError] = useAccountState('', user)
  const [submitting, setSubmitting] = useAccountState(false, user)
  const [recovery, setRecovery] = useAccountState(null, user)
  const [approvedRequest, setApprovedRequest] = useAccountState(null, user)
  const [approvalStatus, setApprovalStatus] = useAccountState('checking', user)
  const inFlight = useRef(false)
  const expiryTimerRef = useRef(null)

  const checkAuthorization = useCallback(async ({ checkMembership = false } = {}) => {
    clearTimeout(expiryTimerRef.current)
    setError('')
    setApprovedRequest(null)
    setApprovalStatus('checking')
    try {
      if (checkMembership) {
        const refreshed = await refreshSession()
        if (refreshed?.storeId && !refreshed.needsOnboarding) {
          navigate(refreshed.storeRole === 'owner' ? '/dashboard' : '/pos', { replace: true })
          return
        }
      }
      const approval = await getFirstBusinessRequest()
      if (!approval) {
        setApprovalStatus('pending')
        return
      }
      const remainingMs = approval.expiresAt - Date.now()
      if (remainingMs <= 0) {
        setApprovedRequest(null)
        setApprovalStatus('expired')
        return
      }
      setApprovedRequest(approval.id)
      setApprovalStatus('approved')
      expiryTimerRef.current = setTimeout(() => {
        setApprovedRequest(null)
        setApprovalStatus('expired')
      }, remainingMs)
    } catch (err) {
      setApprovalStatus('pending')
      setError(err.message)
    }
  }, [navigate, refreshSession, setApprovedRequest, setApprovalStatus, setError])

  useEffect(() => {
    let active = true
    clearTimeout(expiryTimerRef.current)
    setApprovedRequest(null)
    setApprovalStatus('checking')
    getFirstBusinessRequest().then(approval => {
      if (!active) return
      if (!approval) {
        setApprovalStatus('pending')
        return
      }
      const remainingMs = approval.expiresAt - Date.now()
      if (remainingMs <= 0) {
        setApprovedRequest(null)
        setApprovalStatus('expired')
        return
      }
      setApprovedRequest(approval.id)
      setApprovalStatus('approved')
      expiryTimerRef.current = setTimeout(() => {
        if (!active) return
        setApprovedRequest(null)
        setApprovalStatus('expired')
      }, remainingMs)
    })
      .catch(err => {
        if (active) {
          setApprovalStatus('pending')
          setError(err.message)
        }
      })
    return () => { active = false; clearTimeout(expiryTimerRef.current) }
  }, [user, setApprovedRequest, setApprovalStatus, setError])
  useEffect(() => {
    try {
      const saved = getBusinessRecovery(user)
      setRecovery(saved)
      if (saved) setForm(saved.payload)
    } catch (requestError) { setError(requestError.message) }
  }, [user, setRecovery, setForm, setError])

  const isApproved = approvalStatus === 'approved' && Boolean(approvedRequest)

  async function submit(event) {
    event.preventDefault()
    if (inFlight.current || !isApproved) return
    if (!form.name.trim()) return
    const contactCheck = validatePhMobileInput(form.contact, { required: false })
    if (!contactCheck.valid) {
      setContactError(contactCheck.error)
      setError(contactCheck.error)
      return
    }
    setContactError('')
    inFlight.current = true
    setError('')
    setSubmitting(true)
    try {
      const result = await createBusiness({ ...form, contact: contactCheck.value || '', ...(recovery ? { requestId: recovery.requestId } : {}) }, { user, approvedRequest })
      setApprovalStatus('created')
      const refreshed = await refreshSession()
      if (refreshed?.storeId !== result.storeId || refreshed.storeRole !== 'owner') throw new Error('Your business was saved. Retry to verify your Owner membership before continuing.')
      navigate('/dashboard', { replace: true, state: { notice: `Your business has been created successfully. Welcome to ${result.name}.` } })
    } catch (requestError) {
      setError(requestError.message || 'Could not create your business. Try again.')
    } finally {
      try { setRecovery(getBusinessRecovery(user)) } catch (requestError) { setError(requestError.message) }
      inFlight.current = false
      setSubmitting(false)
    }
  }

  return <main className="grid min-h-dvh place-items-center bg-slate-50 px-5 py-10">
    <section className="w-full max-w-xl rounded-3xl border border-slate-100 bg-white p-6 shadow-soft sm:p-9">
      <div className="mb-8 flex items-start justify-between gap-4"><div><div className="mb-4 grid h-12 w-12 place-items-center rounded-2xl bg-sari-50 text-sari-700"><Store size={23}/></div><h1 className="text-3xl font-black tracking-tight text-slate-950">Set up your business</h1><p className="mt-2 text-sm leading-6 text-slate-500">You are signed in as {formatFullName(user) || user?.mobileNumber || 'Store Owner'}. Create your store to receive the Owner role and start using Grosari POS.</p></div><button type="button" onClick={() => logout()} className="rounded-xl p-2 text-slate-400 hover:bg-slate-50" aria-label="Sign out"><LogOut size={18}/></button></div>
      {error && <div role="alert" className="mb-5 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">{error}</div>}
      {recovery && <p role="status" className="mb-5 rounded-xl bg-amber-50 p-4 text-sm">A saved business setup is ready to resume. Retry with these original details to recover it safely.</p>}
      {!error && approvalStatus === 'checking' && <div role="status" className="mb-5 flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600"><LoaderCircle size={16} className="shrink-0 animate-spin text-slate-500"/><span>Checking business setup authorization…</span></div>}
      {!error && approvalStatus === 'pending' && <div role="status" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">Business setup is awaiting Owner authorization.</p><button type="button" onClick={() => checkAuthorization({ checkMembership: true })} className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-100"><RefreshCw size={13}/>Check authorization status</button></div><p className="mt-1 text-xs leading-5 text-amber-800">An authorized Owner approval is required before you can enter store details or create a business.</p></div>}
      {!error && isApproved && <p role="status" className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">Your business setup is approved. You can now create your store.</p>}
      {!error && approvalStatus === 'expired' && <div role="status" className="mb-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">Your business setup approval has expired. Please request a new authorization.</p><button type="button" onClick={() => checkAuthorization({ checkMembership: true })} className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-bold text-amber-900 hover:bg-amber-100"><RefreshCw size={13}/>Check authorization status</button></div><p className="mt-1 text-xs leading-5 text-amber-800">Form submission is disabled until a new 15-minute Owner approval window is authorized.</p></div>}
      {!error && approvalStatus === 'created' && <p role="status" className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">Your business has been created successfully.</p>}
      <form onSubmit={submit} noValidate={!isApproved} className="space-y-5">
        <fieldset disabled={submitting || !isApproved || Boolean(recovery)} className="space-y-5 disabled:opacity-60">
        <label className="block"><span className="mb-2 block text-sm font-semibold text-slate-700">Business name</span><span className="relative block"><Building2 size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"/><input required={isApproved} maxLength={160} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className="min-h-12 w-full rounded-xl border border-slate-200 pl-11 pr-4 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 disabled:cursor-not-allowed disabled:bg-slate-50" placeholder="e.g. Nena's Sari-Sari Store"/></span></label>
        <label className="block"><span className="mb-2 block text-sm font-semibold text-slate-700">Business type</span><select value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value })} className="min-h-12 w-full rounded-xl border border-slate-200 px-4 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 disabled:cursor-not-allowed disabled:bg-slate-50">{BUSINESS_TYPES.map((type) => <option key={type}>{type}</option>)}</select></label>
        <div className="grid gap-5 sm:grid-cols-2"><label className="block"><span className="mb-2 block text-sm font-semibold text-slate-700">Address <span className="font-normal text-slate-400">(optional)</span></span><span className="relative block"><MapPin size={18} className="absolute left-3.5 top-3.5 text-slate-400"/><textarea maxLength={500} value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} className="min-h-24 w-full resize-y rounded-xl border border-slate-200 py-3 pl-11 pr-4 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 disabled:cursor-not-allowed disabled:bg-slate-50"/></span></label><label className="block"><span className="mb-2 block text-sm font-semibold text-slate-700">Contact number <span className="font-normal text-slate-400">(optional)</span></span><span className="relative block"><Phone size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"/><input type="tel" inputMode="numeric" maxLength={getPhMobileMaxLength(form.contact)} value={form.contact} onChange={(event) => { const s = sanitizePhMobileInput(event.target.value); setContactError(s.error || ''); setForm({ ...form, contact: s.value }) }} placeholder="09171234567 or 639171234567" className="min-h-12 w-full rounded-xl border border-slate-200 pl-11 pr-4 text-sm outline-none focus:border-sari-600 focus:ring-4 focus:ring-sari-100 disabled:cursor-not-allowed disabled:bg-slate-50"/></span>{contactError && <span role="alert" className="mt-1 block text-xs font-semibold text-rose-600">{contactError}</span>}</label></div>
        </fieldset>
        <div className="rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-600"><strong>Currency:</strong> PHP (Philippine peso)</div>
        <button type={isApproved ? 'submit' : 'button'} disabled={submitting || !isApproved} aria-disabled={submitting || !isApproved} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sari-700 px-4 text-sm font-bold text-white hover:bg-sari-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500">{submitting && <LoaderCircle size={18} className="animate-spin"/>}{submitting ? 'Creating your business…' : 'Create business and continue'}</button>
        {!isApproved && approvalStatus !== 'checking' && <p className="text-center text-xs text-slate-500">An authorized Owner approval is required before creating a business.</p>}
      </form>
    </section>
  </main>
}
