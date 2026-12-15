import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, ListFilter } from 'lucide-react'
import { DATE_PRESETS } from '../../services/analyticsData'

export const COMPACT_DATE_PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: 'last7', label: 'Last 7 Days' },
  { id: 'last30', label: 'Last 30 Days' },
  { id: 'thisMonth', label: 'This Month' },
  { id: 'custom', label: 'Custom Range' },
]

/**
 * Compact responsive Date Range dropdown button (defaults to "Today")
 * with a 3-line filter menu icon and optional Custom Range date inputs.
 */
export default function DateRangeDropdown({
  preset = 'today',
  customStart = '',
  customEnd = '',
  onPresetChange,
  onCustomStartChange,
  onCustomEndChange,
}) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef(null)

  const options = COMPACT_DATE_PRESETS.length ? COMPACT_DATE_PRESETS : DATE_PRESETS
  const activeOption = options.find((opt) => opt.id === preset) || options[0]

  useEffect(() => {
    if (!open) return undefined
    function handleOutsideClick(event) {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setOpen(false)
      }
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handleOutsideClick)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  return (
    <div ref={containerRef} className="relative flex flex-wrap items-center gap-2">
      <div className="relative">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`Date range: ${activeOption.label}`}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-800 shadow-sm transition hover:border-sari-500 hover:bg-sari-50/50"
        >
          <ListFilter size={15} className="shrink-0 text-sari-700" aria-hidden="true" />
          <span>{activeOption.label}</span>
          <ChevronDown size={14} className={`shrink-0 text-slate-400 transition ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>

        {open && (
          <div
            role="menu"
            aria-label="Date range options"
            className="absolute left-0 top-full z-40 mt-1.5 w-48 overflow-hidden rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xl"
          >
            {options.map((opt) => {
              const selected = opt.id === preset
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  onClick={() => {
                    onPresetChange?.(opt.id)
                    setOpen(false)
                  }}
                  className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs font-bold transition ${
                    selected
                      ? 'bg-sari-50 text-sari-800'
                      : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span>{opt.label}</span>
                  {selected && <Check size={14} className="text-sari-700" />}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {preset === 'custom' && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="Custom start date"
            value={customStart}
            onChange={(e) => onCustomStartChange?.(e.target.value)}
            className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-base outline-none focus:border-sari-600 focus:ring-2 focus:ring-sari-100 sm:text-xs"
          />
          <span className="text-xs font-semibold text-slate-400">to</span>
          <input
            type="date"
            aria-label="Custom end date"
            value={customEnd}
            onChange={(e) => onCustomEndChange?.(e.target.value)}
            className="min-h-11 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-base outline-none focus:border-sari-600 focus:ring-2 focus:ring-sari-100 sm:text-xs"
          />
        </div>
      )}
    </div>
  )
}
