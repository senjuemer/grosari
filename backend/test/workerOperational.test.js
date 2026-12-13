import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createJobRunner } from '../src/jobRunner.js'
import { createWorkerLifecycle } from '../src/workerLifecycle.js'

test('scheduler retries repository failures without overlap and stops scheduling on shutdown', async () => {
  let calls = 0
  let complete
  const recovered = new Promise((resolve) => { complete = resolve })
  const runner = createJobRunner({
    batchSize: 1,
    repository: {
      claim: async () => {
        calls += 1
        if (calls === 1) throw new Error('private diagnostic')
        complete()
        return null
      },
      finish: async () => true,
    },
    handle: async () => ({ status: 'sent' }),
  })
  const events = []
  const lifecycle = createWorkerLifecycle({ runners: [runner], intervalMs: 5, report: (event) => events.push(event) })
  lifecycle.start()
  lifecycle.start()
  await recovered
  await lifecycle.stop()
  const before = calls
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(calls, before)
  assert.equal(events[0].failures, 1)
  assert.equal(JSON.stringify(events).includes('private'), false)
})
