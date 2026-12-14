import { useEffect, useState } from 'react'
import { Database, Radio, Server, ShoppingBasket } from 'lucide-react'
import PageHeader from '../components/common/PageHeader'
import { fetchBackendDualDbStatus } from '../services/expressSyncClient'
import { isLocalDesktopMysqlEnvironment } from '../services/syncSchedule'

const hostedFlows = [
  {
    icon: ShoppingBasket,
    title: '1. Express Backend & Cloud Primary',
    text: 'All authenticated POS sales, inventory updates, Utang, GCash, eLoad, and profile edits go through the Express API to keep your store data synchronized across mobile and desktop devices.',
  },
  {
    icon: Database,
    title: '2. Offline IndexedDB Outbox',
    text: 'When store internet drops, browser IndexedDB captures sales and pending operations locally on this device and flushes them automatically once connectivity returns.',
  },
]

const localDesktopFlows = [
  {
    icon: Radio,
    title: '3. Local MySQL Workbench Mirror (grosari_local)',
    text: 'Running the local Express backend alongside MySQL 8.4 (127.0.0.1:3306) keeps all 10 core tables (users, store, products, pos, inventory, sales, utang, gcash, eload, sync) mirrored bidirectionally.',
  },
  {
    icon: Server,
    title: '4. Desktop Dual-Database Setup',
    text: 'Start the local backend with "npm --prefix backend run dev" (BACKEND_MODE=supabase + DB_HOST=127.0.0.1 DB_NAME=grosari_local in backend/.env) and point desktop VITE_API_BASE_URL=http://localhost:4000.',
  },
]

export default function IntegrationGuide({ embedded = false }) {
  const [showLocalMysql, setShowLocalMysql] = useState(false)

  useEffect(() => {
    let active = true
    void fetchBackendDualDbStatus()
      .then((status) => {
        if (active) setShowLocalMysql(isLocalDesktopMysqlEnvironment(status))
      })
      .catch(() => {})
    return () => { active = false }
  }, [])

  const flows = showLocalMysql ? [...hostedFlows, ...localDesktopFlows] : hostedFlows
  const Container = embedded ? 'section' : 'main'
  return (
    <Container className={`${embedded ? '' : 'mx-auto max-w-[1000px]'} space-y-5`}>
      <PageHeader
        title="Integration Guide"
        description={
          showLocalMysql
            ? 'How Grosari connects Express, Supabase PostgreSQL, browser offline storage, and local MySQL Workbench.'
            : 'How Grosari keeps your store synchronized across devices with offline-resilient browser storage.'
        }
      />
      <div className="grid gap-4 sm:grid-cols-2">
        {flows.map((flow) => {
          const Icon = flow.icon
          return (
            <article key={flow.title} className="rounded-2xl border border-slate-200 bg-white p-5">
              <span className="grid h-11 w-11 place-items-center rounded-xl bg-sari-50 text-sari-700"><Icon /></span>
              <h2 className="mt-4 font-black">{flow.title}</h2>
              <p className="mt-2 text-sm leading-6 text-slate-500">{flow.text}</p>
            </article>
          )
        })}
      </div>
      {showLocalMysql && (
        <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5">
          <h2 className="font-black text-emerald-950">Local MySQL Mirror Quick Commands</h2>
          <pre className="mt-2 overflow-x-auto rounded-xl bg-white/90 p-3 font-mono text-xs text-slate-800">
{`# backend/.env
BACKEND_MODE=supabase
DB_HOST=127.0.0.1
DB_PORT=3306
DB_NAME=grosari_local

# Run local Express server with live Supabase <-> MySQL dual-write mirror
npm --prefix backend run dev`}
          </pre>
        </section>
      )}
    </Container>
  )
}
