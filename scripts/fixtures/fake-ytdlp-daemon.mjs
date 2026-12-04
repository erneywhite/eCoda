// Stand-in for resources/yt-dlp-daemon.py, used by
// scripts/test-ytdlp-daemon-node.mjs. Speaks the same newline-delimited JSON
// protocol. The "zipapp path" argument selects the behaviour:
//   ok    — answers every resolve with url 'u-<videoId>'
//   fail  — answers ok:false, error 'Video unavailable'
//   crash — exits with code 1 right away
//   hang  — reads requests and never answers
import { createInterface } from 'node:readline'

const mode = process.argv[2] ?? 'ok'
if (mode === 'crash') process.exit(1)

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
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
})
rl.on('close', () => process.exit(0))
