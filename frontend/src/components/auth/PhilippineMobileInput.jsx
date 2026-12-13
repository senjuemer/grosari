import PhilippineFlag from './PhilippineFlag'

function formatNationalNumber(digits) {
  if (digits.length <= 3) return digits
  if (digits.length <= 6) return `${digits.slice(0, 3)} ${digits.slice(3)}`
  return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`
}

export default function PhilippineMobileInput({
  id,
  label = 'Mobile Number',
  value = '',
  onChange,
  disabled = false,
  required = true,
}) {
  const digits = String(value).replace(/\D/g, '').slice(0, 10)

  function handleChange(event) {
    const raw = event.target.value
    if (!/^[\d\s]*$/.test(raw)) return

    const nextDigits = raw.replace(/\s/g, '')
    if (nextDigits.length > 10) return
    onChange?.(nextDigits)
  }

  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-sm font-semibold text-slate-700">{label}</label>
      <span className="flex min-h-12 items-center overflow-hidden rounded-xl border border-slate-200 bg-white transition focus-within:border-sari-600 focus-within:ring-4 focus-within:ring-sari-100">
        <span
          role="img"
          aria-label="Philippines"
          className="inline-flex h-full shrink-0 items-center gap-1.5 pl-3.5 pr-3 text-sm font-semibold text-slate-700"
        >
          <PhilippineFlag />
          <span>+63</span>
        </span>
        <span aria-hidden="true" className="h-6 w-px shrink-0 bg-slate-200" />
        <input
          id={id}
          name="mobile"
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          maxLength={12}
          required={required}
          disabled={disabled}
          value={formatNationalNumber(digits)}
          onChange={handleChange}
          placeholder="9XXXXXXXXX"
          className="min-h-12 min-w-0 flex-1 bg-transparent px-3 text-sm outline-none placeholder:text-slate-400 disabled:cursor-not-allowed"
        />
      </span>
    </div>
  )
}
