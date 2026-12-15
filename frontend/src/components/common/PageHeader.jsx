export default function PageHeader({ eyebrow = 'Store workspace', title, description, action }) {
  return (
    <div className="mb-5 flex flex-col gap-3.5 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <p className="mb-1.5 inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-[0.22em] text-sari-700">
          <span className="h-1.5 w-1.5 rounded-full bg-amber-400" aria-hidden="true" />
          {eyebrow}
        </p>
        <h1 className="text-2xl font-black tracking-tight text-slate-950 lg:text-3xl">{title}</h1>
        {description && <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}

