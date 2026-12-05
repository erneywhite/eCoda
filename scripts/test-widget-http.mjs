// Tests for src/main/widget-http.ts: the real HTTP server on loopback with
// stub assets. Routes, Host guard, methods, covers, fonts, SSE frames and
// broadcast, client count, stop() closing open streams and freeing the
// port, and the EADDRINUSE fallback. Node 23.6+ loads the .ts directly.
// Run: node scripts/test-widget-http.mjs
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { createServer, request } from 'node:http'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// widget-http.ts imports './widget-logic' without an extension (bundler
// style); point Node at the .ts file.
register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === './widget-logic' && (context.parentURL ?? '').includes('/src/main/widget-http')) {
    return next('./widget-logic.ts', context)
  }
  return next(specifier, context)
}`),
  import.meta.url
)
const { createWidgetServer, WIDGET_CSP } = await import('../src/main/widget-http.ts')

const dir = mkdtempSync(join(tmpdir(), 'ecoda-widget-test-'))
const fontPath = join(dir, 'f.woff2')
writeFileSync(fontPath, Buffer.from([1, 2, 3, 4]))
const coverFile = join(dir, 'dQw4w9WgXcQ.jpg')
writeFileSync(coverFile, Buffer.from([0xff, 0xd8, 0xff, 0x00]))

const assets = {
  html: '<!doctype html><p>widget</p>',
  css: 'body{}',
  js: 'import "./widget-core.js"',
  core: 'export const x = 1',
  fonts: { 'onest-latin': fontPath },
  coverPath: (id) => (id === 'dQw4w9WgXcQ' ? coverFile : null)
}

function req(port, path, { method = 'GET', host, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const r = request(
      { host: '127.0.0.1', port, path, method, headers: { host: host ?? `127.0.0.1:${port}`, ...headers } },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
      }
    )
    r.on('error', reject)
    r.end()
  })
}

// Opens /events and collects the raw stream text.
function openSse(port) {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path: '/events', headers: { host: `localhost:${port}` } }, (res) => {
      const s = { res, req: r, text: '', closed: false, headers: res.headers, status: res.statusCode }
      res.setEncoding('utf8')
      res.on('data', (c) => (s.text += c))
      res.on('close', () => (s.closed = true))
      res.on('error', () => (s.closed = true))
      resolve(s)
    })
    r.on('error', (e) => {
      if (e.code !== 'ECONNRESET') reject(e)
    })
    r.end()
  })
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, what, ms = 2000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (fn()) return
    await wait(10)
  }
  assert.fail(`timed out waiting for ${what}`)
}

function frames(text) {
  return text
    .split('\n\n')
    .filter((f) => f.startsWith('event: '))
    .map((f) => {
      const [ev, ...data] = f.split('\n')
      return { event: ev.slice(7), data: JSON.parse(data.map((d) => d.slice(6)).join('\n')) }
    })
}

const counts = []
const srv = createWidgetServer({ assets, onClients: (n) => counts.push(n), keepAliveMs: 50 })

try {
  const port = await srv.start([0])
  assert.ok(port > 0)
  assert.equal(srv.port(), port)

  // Routes and headers.
  {
    const r = await req(port, '/?view=strip&preview=1')
    assert.equal(r.status, 200)
    assert.equal(r.headers['content-type'], 'text/html; charset=utf-8')
    assert.equal(r.headers['cache-control'], 'no-store')
    assert.equal(r.headers['content-security-policy'], WIDGET_CSP)
    assert.match(WIDGET_CSP, /default-src 'none'/)
    assert.equal(r.body.toString(), assets.html)
    assert.equal((await req(port, '/widget.css')).headers['content-type'], 'text/css; charset=utf-8')
    const js = await req(port, '/widget.js')
    assert.equal(js.headers['content-type'], 'text/javascript; charset=utf-8')
    assert.equal(js.body.toString(), assets.js)
    assert.equal((await req(port, '/widget-core.js')).body.toString(), assets.core)
    assert.equal((await req(port, '/nope')).status, 404)
    assert.equal((await req(port, '/widget.css/')).status, 404)
    // HEAD: headers, no body.
    const h = await req(port, '/', { method: 'HEAD' })
    assert.equal(h.status, 200)
    assert.equal(h.body.length, 0)
  }

  // Fonts: whitelist only.
  {
    const f = await req(port, '/fonts/onest-latin.woff2')
    assert.equal(f.status, 200)
    assert.equal(f.headers['content-type'], 'font/woff2')
    assert.deepEqual([...f.body], [1, 2, 3, 4])
    assert.equal((await req(port, '/fonts/other.woff2')).status, 404)
    assert.equal((await req(port, '/fonts/toString.woff2')).status, 404)
    assert.equal((await req(port, '/fonts/..%2Fx.woff2')).status, 404)
  }

  // Covers.
  {
    const c = await req(port, '/cover/dQw4w9WgXcQ')
    assert.equal(c.status, 200)
    assert.equal(c.headers['content-type'], 'image/jpeg')
    assert.equal(c.body.length, 4)
    assert.equal((await req(port, '/cover/aaaaaaaaaaa')).status, 404)
    assert.equal((await req(port, '/cover/short')).status, 404)
    assert.equal((await req(port, '/cover/..%2F..%2Fsecret')).status, 404)
  }

  // Host guard (DNS rebinding) and methods.
  {
    assert.equal((await req(port, '/', { host: 'evil.example:' + port })).status, 403)
    assert.equal((await req(port, '/', { host: '127.0.0.1' })).status, 403)
    assert.equal((await req(port, '/', { host: `127.0.0.1:${port + 1}` })).status, 403)
    assert.equal((await req(port, '/events', { host: 'evil.example' })).status, 403)
    assert.equal((await req(port, '/', { host: `localhost:${port}` })).status, 200)
    const p = await req(port, '/', { method: 'POST' })
    assert.equal(p.status, 405)
    assert.equal(p.headers.allow, 'GET, HEAD')
    assert.equal((await req(port, '/', { method: 'DELETE' })).status, 405)
  }

  // Cross-site guard: a web page can't probe covers or open the stream,
  // the Settings iframe can still load the page.
  {
    const xs = (mode) => ({ headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': mode } })
    assert.equal((await req(port, '/cover/dQw4w9WgXcQ', xs('no-cors'))).status, 403)
    assert.equal((await req(port, '/events', xs('cors'))).status, 403)
    assert.equal((await req(port, '/widget.js', xs('no-cors'))).status, 403)
    assert.equal((await req(port, '/', xs('navigate'))).status, 200)
    assert.equal((await req(port, '/cover/dQw4w9WgXcQ', { headers: { origin: 'https://evil.example' } })).status, 403)
    const own = { headers: { 'sec-fetch-site': 'same-origin', origin: `http://127.0.0.1:${port}` } }
    assert.equal((await req(port, '/cover/dQw4w9WgXcQ', own)).status, 200)
    assert.equal((await req(port, '/cover/dQw4w9WgXcQ', { headers: { 'sec-fetch-site': 'none' } })).status, 200)
  }

  // Backpressure: a client that stops reading doesn't make the server
  // buffer without limit. Spectrum frames are skipped for it; other frames
  // queue until SSE_MAX_BUFFER, then it is dropped. A reading client stays.
  {
    const reader = await openSse(port)
    const stuck = await openSse(port)
    stuck.res.pause()
    await until(() => srv.clients() === 2, 'two clients for backpressure')
    for (let i = 0; i < 20000; i++) srv.sendSpectrum(new Array(32).fill(i % 100))
    await wait(50)
    assert.equal(srv.clients(), 2, 'spectrum floods alone never drop a client')
    const bigTitle = 'x'.repeat(290)
    for (let i = 0; i < 200000 && srv.clients() === 2; i++) {
      srv.setState(
        { id: 'dQw4w9WgXcQ', title: bigTitle, artist: bigTitle, cover: '', duration: 100, position: i % 100, paused: false, accent: '#112233', next: null },
        i
      )
      // Small bursts so the reading client (same process) keeps up.
      if (i % 50 === 0) await new Promise((r) => setImmediate(r))
    }
    await until(() => srv.clients() === 1, 'stuck client dropped')
    assert.equal(reader.closed, false)
    reader.req.destroy()
    stuck.req.destroy()
    await until(() => srv.clients() === 0, 'backpressure clients gone')
    srv.setState(null, 0)
  }

  // SSE: first frames, broadcast, client count.
  {
    srv.setSettings({ view: 'card', lang: 'en' })
    srv.setState(
      {
        id: 'dQw4w9WgXcQ',
        title: 'T',
        artist: 'A',
        cover: 'media://thumb/dQw4w9WgXcQ',
        duration: 100,
        position: 5,
        paused: false,
        accent: '#112233',
        next: null
      },
      777
    )
    const a = await openSse(port)
    assert.equal(a.status, 200)
    assert.match(a.headers['content-type'], /^text\/event-stream/)
    assert.match(a.headers['cache-control'], /no-cache/)
    assert.equal(a.headers['x-accel-buffering'], 'no')
    await until(() => frames(a.text).length >= 2, 'first frames')
    const f = frames(a.text)
    assert.equal(f[0].event, 'settings')
    assert.deepEqual(f[0].data, { view: 'card', lang: 'en' })
    assert.equal(f[1].event, 'state')
    assert.equal(f[1].data.cover, '/cover/dQw4w9WgXcQ')
    assert.equal(f[1].data.at, 777)
    await until(() => srv.clients() === 1, 'client count 1')
    assert.equal(counts.at(-1), 1)

    const b = await openSse(port)
    await until(() => srv.clients() === 2, 'client count 2')
    srv.sendSpectrum(new Array(32).fill(3))
    srv.setState(null, 1)
    await until(
      () => frames(a.text).some((x) => x.event === 'spectrum') && frames(b.text).some((x) => x.event === 'spectrum'),
      'spectrum broadcast'
    )
    await until(() => frames(b.text).filter((x) => x.event === 'state').at(-1)?.data === null, 'null state')
    // Keep-alive comments go out.
    await until(() => a.text.includes(': keep-alive'), 'keep-alive')

    // A client disconnecting is counted.
    b.req.destroy()
    await until(() => srv.clients() === 1, 'client count back to 1')
    assert.equal(counts.at(-1), 1)

    // stop(): open streams are closed, the port is freed.
    await srv.stop()
    await until(() => a.closed, 'open SSE closed by stop()')
    assert.equal(srv.clients(), 0)
    assert.equal(srv.port(), null)
    assert.equal(counts.at(-1), 0)
    await assert.rejects(req(port, '/'), (e) => e.code === 'ECONNREFUSED')
    // The same port can be taken again right away.
    const again = createWidgetServer({ assets })
    assert.equal(await again.start([port]), port)
    await again.stop()
    // stop() twice is fine.
    await srv.stop()
  }

  // Port fallback: busy ports are skipped, all busy → 'port-busy'.
  {
    const blocker = createServer()
    await new Promise((r) => blocker.listen(0, '127.0.0.1', r))
    const busy = blocker.address().port
    const s2 = createWidgetServer({ assets })
    const got = await s2.start([busy, 0])
    assert.notEqual(got, busy)
    assert.ok(got > 0)
    await s2.stop()

    const s3 = createWidgetServer({ assets })
    await assert.rejects(s3.start([busy, busy]), (e) => e.code === 'port-busy')
    assert.equal(s3.port(), null)
    await s3.stop()

    // Another listen error → 'failed'.
    const s4 = createWidgetServer({ assets })
    await assert.rejects(s4.start([70000]), (e) => e.code === 'failed')
    await new Promise((r) => blocker.close(r))
  }
} finally {
  await srv.stop()
  rmSync(dir, { recursive: true, force: true })
}

console.log('test-widget-http: ok')
