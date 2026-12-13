export function createJobRunner({ repository, handle, batchSize = 20 }) {
  if (!repository?.claim || !repository?.finish || typeof handle !== 'function' || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new TypeError('Durable job dependencies required')
  let active = null, stopped = false
  async function batch() {
    let completed = 0
    for (let i = 0; i < batchSize && !stopped; i++) {
      const job = await repository.claim()
      if (!job) break
      let status = 'retry_pending'
      try { const outcome = (await handle(job.id, job))?.status; status = ['sent', 'rejected'].includes(outcome) ? outcome : 'retry_pending' } catch { /* no provider diagnostics */ }
      await repository.finish({ id: job.id, lease: job.lease, status })
      completed++
    }
    return completed
  }
  return Object.freeze({
    tick() { if (stopped) return Promise.resolve(0); if (!active) active = batch().finally(() => { active = null }); return active },
    async stop() { stopped = true; await active },
  })
}
