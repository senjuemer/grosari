// No automatic hosted dependencies. A caller must explicitly compose workers.
export function createWorkerLifecycle({ runners = [], intervalMs = 1000, report = () => {} } = {}) {
  if (!Number.isInteger(intervalMs) || intervalMs < 1 || runners.some(runner => typeof runner.tick !== 'function' || typeof runner.stop !== 'function')) throw new TypeError('Valid worker lifecycle dependencies required')
  let timer, active, stopped = false, started = false
  async function cycle() {
    if (stopped) return
    active = Promise.allSettled(runners.map(runner => Promise.resolve().then(() => runner.tick())))
    const results = await active
    active = null
    try { report({ event: 'worker_cycle', failures: results.filter(result => result.status === 'rejected').length }) } catch { /* telemetry cannot stop recovery */ }
    if (!stopped) timer = setTimeout(cycle, intervalMs)
  }
  return {
    start() { if (started || stopped) return; started = true; void cycle() },
    async stop() { stopped = true; clearTimeout(timer); await Promise.all(runners.map(runner => runner.stop())); await active },
  }
}
