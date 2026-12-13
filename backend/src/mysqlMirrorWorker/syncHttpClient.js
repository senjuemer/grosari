export class SyncHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'SyncHttpError';
    this.status = status;
  }
}

export function createSyncHttpClient({ apiBaseUrl, syncToken, fetchImpl = fetch, timeoutMs = 15000 }) {
  const baseUrl = String(apiBaseUrl).replace(/\/$/, '');

  async function requestJson(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        ...options,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${syncToken}`,
          'Content-Type': 'application/json',
          ...(options.headers || {}),
        },
      });
      const text = await response.text();
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = { message: text };
      }
      if (!response.ok) {
        throw new SyncHttpError(response.status, payload?.message || `Sync HTTP ${response.status}`);
      }
      return payload;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    beginSnapshot: (storeId) =>
      requestJson(`/mysql-sync/snapshot?storeId=${encodeURIComponent(storeId)}`),
    pullEvents: ({ storeId, afterSeq = 0, limit = 100 }) =>
      requestJson(
        `/mysql-sync/events?storeId=${encodeURIComponent(storeId)}&afterSeq=${Number(afterSeq)}&limit=${Number(limit)}`
      ),
    ackEvents: ({ storeId, eventIds, checkpointSeq }) =>
      requestJson('/mysql-sync/ack', {
        method: 'POST',
        body: JSON.stringify({ storeId, eventIds, checkpointSeq }),
      }),
    reconcileSummary: (storeId) =>
      requestJson(`/mysql-sync/reconcile?storeId=${encodeURIComponent(storeId)}`),
  };
}
