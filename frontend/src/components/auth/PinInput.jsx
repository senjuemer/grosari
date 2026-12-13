import { useRef } from 'react'

const PIN_LENGTH = 6

export default function PinInput({
  value = '',
  onChange,
  label = '6-digit PIN',
  id = 'pin-input',
  disabled = false,
  autoFocus = false,
  error = '',
  name = 'pin',
}) {
  const inputRefs = useRef([])
  const digits = Array.from({ length: PIN_LENGTH }, (_, idx) => String(value || '').replace(/\D/g, '')[idx] || '')

  function emitDigits(nextDigits) {
    onChange?.(nextDigits.join('').slice(0, PIN_LENGTH))
  }

  function focusIndex(index) {
    const target = inputRefs.current[Math.max(0, Math.min(PIN_LENGTH - 1, index))]
    target?.focus?.()
    target?.select?.()
  }

  function handleChange(index, event) {
    const raw = event.target.value.replace(/\D/g, '')
    if (!raw) {
      const next = [...digits]
      next[index] = ''
      emitDigits(next)
      return
    }
    if (raw.length > 1) {
      // Handle paste or autofill into a single box
      const next = [...digits]
      for (let offset = 0; offset < raw.length && index + offset < PIN_LENGTH; offset += 1) {
        next[index + offset] = raw[offset]
      }
      emitDigits(next)
      focusIndex(Math.min(PIN_LENGTH - 1, index + raw.length))
      return
    }
    const next = [...digits]
    next[index] = raw
    emitDigits(next)
    if (index < PIN_LENGTH - 1) {
      focusIndex(index + 1)
    }
  }

  function handleKeyDown(index, event) {
    if (event.key === 'Backspace') {
      if (digits[index]) {
        const next = [...digits]
        next[index] = ''
        emitDigits(next)
        event.preventDefault()
      } else if (index > 0) {
        const next = [...digits]
        next[index - 1] = ''
        emitDigits(next)
        focusIndex(index - 1)
        event.preventDefault()
      }
    } else if (event.key === 'ArrowLeft' && index > 0) {
      focusIndex(index - 1)
      event.preventDefault()
    } else if (event.key === 'ArrowRight' && index < PIN_LENGTH - 1) {
      focusIndex(index + 1)
      event.preventDefault()
    }
  }

  function handlePaste(index, event) {
    const pasted = (event.clipboardData?.getData('text') || '').replace(/\D/g, '')
    if (!pasted) return
    event.preventDefault()
    const next = [...digits]
    const startAt = pasted.length >= PIN_LENGTH ? 0 : index
    for (let offset = 0; offset < pasted.length && startAt + offset < PIN_LENGTH; offset += 1) {
      next[startAt + offset] = pasted[offset]
    }
    emitDigits(next)
    focusIndex(Math.min(PIN_LENGTH - 1, startAt + pasted.length))
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={`${id}-0`} className="text-sm font-semibold text-slate-700">
          {label}
        </label>
      </div>
      <div
        role="group"
        aria-label={label}
        className="grid grid-cols-6 gap-2 sm:gap-2.5"
      >
        {digits.map((digit, index) => (
          <input
            key={index}
            ref={(el) => {
              inputRefs.current[index] = el
            }}
            id={`${id}-${index}`}
            name={`${name}-${index}`}
            type="password"
            inputMode="numeric"
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            pattern="[0-9]*"
            maxLength={6}
            disabled={disabled}
            autoFocus={autoFocus && index === 0}
            value={digit}
            aria-label={`${label} digit ${index + 1}`}
            onChange={(e) => handleChange(index, e)}
            onKeyDown={(e) => handleKeyDown(index, e)}
            onPaste={(e) => handlePaste(index, e)}
            className={`h-12 w-full rounded-xl border text-center text-lg font-black outline-none transition sm:h-13 ${
              error
                ? 'border-rose-300 bg-rose-50/40 text-rose-900 focus:border-rose-500 focus:ring-4 focus:ring-rose-100'
                : 'border-slate-200 bg-white text-slate-900 focus:border-sari-600 focus:ring-4 focus:ring-sari-100'
            } disabled:cursor-not-allowed disabled:bg-slate-50`}
          />
        ))}
      </div>
      {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
    </div>
  )
}
