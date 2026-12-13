export function createShutdown({ server, workers = [], closeResources = async () => {}, timeoutMs = 10000 }) {
  let closing
  return () => {
    if (closing) return closing
    closing = (async () => {
      let timer
      const drained = Promise.all([
        new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
        ...workers.map(worker => worker.stop()),
      ]).then(closeResources)
      try {
        await Promise.race([drained, new Promise((_, reject) => { timer = setTimeout(() => { server.closeAllConnections?.(); reject(new Error('Shutdown deadline exceeded')) }, timeoutMs) })])
      } finally { clearTimeout(timer) }
    })()
    return closing
  }
}
