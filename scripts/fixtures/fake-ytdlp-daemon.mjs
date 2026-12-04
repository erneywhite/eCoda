// Stand-in for resources/yt-dlp-daemon.py, used by
// scripts/test-ytdlp-daemon-node.mjs. Speaks the same newline-delimited JSON
// protocol. The "zipapp path" argument selects the behaviour:
//   ok    — answers every resolve with url 'u-<videoId>'
//   fail  — answers ok:false, error 'Video unavailable'
//   crash — prints the banner, then exits with code 1
//   hang  — reads requests and never answers
//   slow  — answers like ok, one request at a time, 150 ms each
//   account — answers like ok with title 't-<videoId>-a<authuser>'
//   noisy — writes a path to stderr at startup (in two pipe writes split
//           inside the path), then answers like ok
// Every mode first prints the startup banner (patch_ok true), like the real
// daemon does on each start.
import { createInterface } from 'node:readline'

const mode = process.argv[2] ?? 'ok'
const banner = JSON.stringify({ id: 0, hello: true, patch_ok: true }) + '\n'
if (mode === 'noisy') {
  process.stderr.write('patch not applied: /synthetic-home/some')
  setTimeout(() => process.stderr.write('one/yt_dlp/_base.py\n'), 30)
}
if (mode === 'crash') {
  // Exit once the banner is out: pipe writes are asynchronous on Windows.
  process.stdout.write(banner, () => process.exit(1))
} else {
  process.stdout.write(banner)
}

// The real daemon handles requests strictly in order.
let chain = Promise.resolve()
const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (mode === 'slow') {
    chain = chain.then(() => new Promise((r) => setTimeout(r, 150))).then(() => handle(line))
    return
  }
  handle(line)
})

function handle(line) {
  let req
  try {
    req = JSON.parse(line)
  } catch {
    return
  }
  if (req.cmd === 'exit') process.exit(0)
  if (req.cmd !== 'resolve') return
  if (mode === 'hang') return
  const title = mode === 'account' ? `t-${req.videoId}-a${req.authuser}` : `t-${req.videoId}`
  const reply =
    mode === 'fail'
      ? { id: req.id, ok: false, error: 'ERROR: [youtube] x: Video unavailable' }
      : { id: req.id, ok: true, title, ext: 'webm', url: `u-${req.videoId}` }
  process.stdout.write(JSON.stringify(reply) + '\n')
}
// Like the real daemon, EOF is seen only after the queued requests.
rl.on('close', () => void chain.then(() => process.exit(0)))
