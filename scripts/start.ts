/* What "npm start" runs in the download: starts the server, then opens the app in the browser. */
import { spawn } from 'node:child_process'

const url = `http://localhost:${process.env.PORT || 4455}`

const running = async () => {
  try {
    const res = await fetch(`${url}/api/state`, { signal: AbortSignal.timeout(2000) })
    return res.ok && Array.isArray(((await res.json()) as { flows?: unknown }).flows)
  } catch {
    return false
  }
}

function openBrowser() {
  const [command, ...args] = process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : [process.platform === 'darwin' ? 'open' : 'xdg-open', url]
  const child = spawn(command, args, { stdio: 'ignore', detached: true })
  // A computer without a desktop has no browser to open. The address is printed anyway.
  child.on('error', () => {})
  child.unref()
}

if (await running()) {
  console.log(`Flowprobe is already running at ${url}`)
} else {
  await import('../server/index.ts')
  for (let i = 0; i < 50 && !(await running()); i++) await new Promise((done) => setTimeout(done, 100))
  console.log('Keep this window open while you use Flowprobe. Press Ctrl+C to stop it.')
}
openBrowser()
