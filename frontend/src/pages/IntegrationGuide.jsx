import { Database, Radio, Server, ShoppingBasket } from 'lucide-react'
import PageHeader from '../components/common/PageHeader'

const flows = [
  { icon: ShoppingBasket, title: '1. Record a sale', text: 'The POS validates sale details and stores supported transactions in this browser’s local database.' },
  { icon: Database, title: '2. Keep local records', text: 'Dexie/IndexedDB stores supported records on the current browser profile. A phone and laptop have separate databases.' },
  { icon: Radio, title: '3. Review sync status', text: 'The Sync Center shows local queue and reconciliation information. Cloud synchronization is disabled in this local-only setup.' },
  { icon: Server, title: '4. Future integrations', text: 'Express remains available for the application’s existing local APIs. No external database, payment gateway, or hosted sync is configured here.' },
]

export default function IntegrationGuide({ embedded = false }) {
  const Container = embedded ? 'section' : 'main'
  return (
    <Container className={`${embedded ? '' : 'mx-auto max-w-[1000px]'} space-y-5`}>
      <PageHeader title="Integration Guide" description="A reference to the current local data boundaries and future integration points." />
      <div className="grid gap-4 sm:grid-cols-2">
        {flows.map((flow) => {
          const Icon = flow.icon
          return <article key={flow.title} className="rounded-2xl border border-slate-200 bg-white p-5"><span className="grid h-11 w-11 place-items-center rounded-xl bg-sari-50 text-sari-700"><Icon /></span><h2 className="mt-4 font-black">{flow.title}</h2><p className="mt-2 text-sm leading-6 text-slate-500">{flow.text}</p></article>
        })}
      </div>
      <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
        <h2 className="font-black text-amber-900">Current integration boundary</h2>
        <p className="mt-2 text-sm leading-6 text-amber-800">This is a reference only. No Supabase connection, external database, automatic GCash verification, or cloud synchronization is active. Local records and settings remain specific to each browser.</p>
      </section>
    </Container>
  )
}
