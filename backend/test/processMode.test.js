import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readProcessMode,createDisabledWorkerServer } from '../src/processMode.js'
test('deployment roles refuse activation and unknown modes',()=>{
 assert.equal(readProcessMode({}),'api')
 assert.equal(readProcessMode({PROCESS_ROLE:'worker',BACKEND_MODE:'supabase'}),'worker')
 for(const env of [{PORT:'NaN'},{PORT:'0'},{PROCESS_ROLE:'unknown'},{PROCESS_ROLE:'worker'},{ENABLE_HOSTED_WORKERS:'true'},{ENABLE_HOSTED_BUSINESS_OPERATIONS:'true'}]) assert.throws(()=>readProcessMode(env))
})
test('worker liveness is distinct from readiness and has no business routes',async()=>{
 const server=createDisabledWorkerServer().listen(0,'127.0.0.1'); await once(server,'listening')
 try { for(const [route,status] of [['health',200],['ready',503],['stores',404]]) assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/${route}`)).status,status) }
 finally {server.closeAllConnections(); await new Promise(resolve=>server.close(resolve))}
})
