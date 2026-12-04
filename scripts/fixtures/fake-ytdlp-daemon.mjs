// Stand-in for resources/yt-dlp-daemon.py, used by
// scripts/test-ytdlp-daemon-node.mjs. Speaks the same newline-delimited JSON
// protocol. The "zipapp path" argument selects the behaviour:
//   ok    — answers every resolve with url 'u-<videoId>'
//   fail  — answers ok:false, error 'Video unavailable'
//   crash — exits with code 1 right away
//   hang  — reads requests and never answers
//   slow  — answers like ok, one request at a time, 150 ms each
import { createInterface } from 'node:readline'

const mode = process.argv[2] ?? 'ok'
if (mode === 'crash') process.exit(1)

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
  const reply =
    mode === 'fail'
      ? { id: req.id, ok: false, error: 'ERROR: [youtube] x: Video unavailable' }
      : { id: req.id, ok: true, title: `t-${req.videoId}`, ext: 'webm', url: `u-${req.videoId}` }
  process.stdout.write(JSON.stringify(reply) + '\n')
}
// Like the real daemon, EOF is seen only after the queued requests.
rl.on('close', () => void chain.then(() => process.exit(0)))
