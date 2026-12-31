/* Builds the download: one zip with the finished app, for every system. Run it with `npm run pack`. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'

const root = join(import.meta.dirname, '..')
const out = join(root, 'release')
const { name, version, description, type, engines, author, license } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

type Entry = { name: string; data: Buffer }

function zip(entries: Entry[]) {
  const now = new Date()
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  const files: Buffer[] = []
  const index: Buffer[] = []
  let at = 0
  for (const e of entries) {
    const path = Buffer.from(e.name)
    const packed = deflateRawSync(e.data)
    const shared = Buffer.alloc(26)
    shared.writeUInt16LE(20, 0)
    shared.writeUInt16LE(8, 4)
    shared.writeUInt16LE(time, 6)
    shared.writeUInt16LE(date, 8)
    shared.writeUInt32LE(crc32(e.data), 10)
    shared.writeUInt32LE(packed.length, 14)
    shared.writeUInt32LE(e.data.length, 18)
    shared.writeUInt16LE(path.length, 22)
    const end = Buffer.alloc(14)
    end.writeUInt32LE((0o100644 << 16) >>> 0, 6)
    end.writeUInt32LE(at, 10)
    // "Made by" 3 is Unix, so that Mac and Linux use the file mode.
    index.push(Buffer.from('PK\x01\x02'), Buffer.from([20, 3]), shared, end, path)
    files.push(Buffer.from('PK\x03\x04'), shared, path, packed)
    at += 30 + path.length + packed.length
  }
  const list = Buffer.concat(index)
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1')
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...files, list, end])
}

const inFolder = (folder: string, as: string): Entry[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => {
    const path = join(f.parentPath, f.name)
    return { name: as + path.slice(folder.length).replaceAll('\\', '/'), data: readFileSync(path) }
  })

/** The packages that the server and the MCP server need. The others are only for building the app. */
function packages() {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages as Record<string, { dependencies?: Record<string, string> }>
  const names = new Set(['yaml', 'zod', '@modelcontextprotocol/server'])
  for (const name of names) for (const next of Object.keys(lock[`node_modules/${name}`].dependencies ?? {})) names.add(next)
  return [...names].flatMap((name) => inFolder(join(root, 'node_modules', name), `node_modules/${name}`))
}

const README = `Flowprobe ${version}
Author: ${author}

A visual API flow tester. It is a web app that runs on your machine.

START
You need Node 24 or later: https://nodejs.org
Open a terminal in this folder and run:

  npm start

The app opens at http://localhost:4455. Press Ctrl+C to stop it.
If that port is taken, set the PORT environment variable to another one.

COMMAND LINE
  node cli.ts list
  node cli.ts run "Demo: event registration"

YOUR DATA
Everything is kept in the "data" folder here. To update, stop Flowprobe, unzip
the new version and copy your "data" folder into it.

Guide: https://github.com/raibann/flowprobe
License: MIT. See LICENSE.
`

mkdirSync(out, { recursive: true })
const app = join(out, 'app')
execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', app, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: 'inherit' })

// The app is built already and its packages are here, so "npm start" only has to start it.
const manifest = { name, version, private: true, description, type, engines, scripts: { start: 'node scripts/start.ts' }, author, license }
// Only files that Git knows, so nothing private in the folder can end up in the download.
const tracked = execFileSync('git', ['ls-files', 'server', 'shared'], { cwd: root, encoding: 'utf8' }).trim().split('\n')
const entries: Entry[] = [
  { name: 'README.txt', data: Buffer.from(README) },
  { name: 'package.json', data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) },
  ...[...tracked, 'cli.ts', 'mcp.ts', 'scripts/start.ts', 'LICENSE'].map((path) => ({ name: path, data: readFileSync(join(root, path)) })),
  ...inFolder(app, 'dist'),
  ...packages(),
]
rmSync(app, { recursive: true })

const top = `flowprobe-${version}`
const data = zip(entries.map((e) => ({ ...e, name: `${top}/${e.name}` })))
writeFileSync(join(out, `${top}.zip`), data)
console.log(`release/${top}.zip  ${(data.length / 1e6).toFixed(1)} MB`)
