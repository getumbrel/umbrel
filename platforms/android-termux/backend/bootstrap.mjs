#!/usr/bin/env node
/**
 * Android bootstrap API for the Umbrel UI preview.
 *
 * This is deliberately NOT the Umbrel backend. It only answers the four
 * read-only requests made during the initial dashboard bootstrap. Mutations,
 * authentication, app management and system controls are not implemented.
 * Never expose this preview server beyond the local device.
 */
import http from 'node:http'

const PORT = Number(process.env.UMBREL_API_PORT || 3001)
const wallpaper = {
  id: '23',
  brandColorHsl: '24 90% 50%',
  hash: 'd9c1579a4044',
}

const procedures = {
  'user.isLoggedIn': () => false,
  'user.language': () => null,
  'user.wallpaper': () => wallpaper,
  'system.status': () => 'running',
}

function trpcResult(value) {
  return { result: { data: { json: value } } }
}

function send(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`)

  if (url.pathname === '/health') {
    return send(res, 200, {
      ok: true,
      mode: 'android-ui-bootstrap-only',
      implemented: Object.keys(procedures),
      warning: 'Not the full Umbrel backend; no login or system mutations.',
    })
  }

  if (req.method !== 'GET' && req.method !== 'POST') {
    return send(res, 405, { error: 'Method not allowed' })
  }

  if (!url.pathname.startsWith('/trpc/')) {
    return send(res, 404, { error: 'Not found' })
  }

  const names = decodeURIComponent(url.pathname.slice('/trpc/'.length)).split(',')
  if (!names.length || names.some((name) => !Object.hasOwn(procedures, name))) {
    return send(res, 501, {
      error: 'Procedure not implemented by the Android bootstrap API',
      supported: Object.keys(procedures),
    })
  }

  const values = names.map((name) => trpcResult(procedures[name]()))
  return send(res, 200, url.searchParams.get('batch') === '1' ? values : values[0])
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[Umbrel Android API] bootstrap-only API listening at http://127.0.0.1:${PORT}`)
  console.log('[Umbrel Android API] Login, mutations and system controls are intentionally unavailable.')
})

function stop() {
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(1), 3000).unref()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
