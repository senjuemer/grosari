import http from 'node:http'
export function readProcessMode(env = process.env) {
  const role = env.PROCESS_ROLE || 'api'
  if (!['api','worker'].includes(role)) throw new Error('Invalid PROCESS_ROLE')
  if (env.PORT !== undefined && (!/^\d+$/.test(env.PORT) || Number(env.PORT)<1 || Number(env.PORT)>65535)) throw new Error('Invalid PORT')
  for (const key of ['ENABLE_HOSTED_WORKERS','ENABLE_HOSTED_BUSINESS_OPERATIONS']) {
    if (env[key] !== undefined && env[key] !== 'false') throw new Error('Hosted activation is unavailable in this release')
  }
  if (role === 'worker' && env.BACKEND_MODE !== 'supabase') throw new Error('Worker requires explicit Supabase mode')
  return role
}
export function createDisabledWorkerServer() {
  return http.createServer((req,res) => {
    res.setHeader('Content-Type','application/json')
    res.setHeader('Cache-Control','no-store')
    if (req.url === '/api/health') return res.end(JSON.stringify({status:'ok',worker:'disabled'}))
    res.statusCode = req.url === '/api/ready' ? 503 : 404
    res.end(JSON.stringify({status:'not_ready',worker:'disabled'}))
  })
}
