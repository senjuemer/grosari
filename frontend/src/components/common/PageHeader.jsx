export default function PageHeader({ eyebrow = 'Store workspace', title, description, action }) {
  return <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between"><div><p className="mb-2 text-[10px] font-extrabold uppercase tracking-[0.24em] text-sari-700">{eyebrow}</p><h1 className="text-2xl font-black tracking-tight text-slate-950 lg:text-3xl">{title}</h1><p className="mt-2 max-w-2xl text-sm text-slate-500">{description}</p></div>{action}</div>
}
