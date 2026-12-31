/* Builds the downloads: one zip per system, with Node inside. Run it with `npm run pack`. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { crc32, deflateRaw, gunzipSync } from 'node:zlib'

const NODE = 'v24.24.0'
const root = join(import.meta.dirname, '..')
const out = join(root, 'release')
const cache = join(out, 'node')
const { version, author } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string; author: string }

type Entry = { name: string; data: Buffer; run?: boolean }
type Target = { name: string; node: string; start: string }

const TARGETS: Target[] = [
  { name: 'windows', node: 'win-x64', start: 'start.cmd' },
  { name: 'mac-apple-chip', node: 'darwin-arm64', start: 'start.command' },
  { name: 'mac-intel', node: 'darwin-x64', start: 'start.command' },
  { name: 'linux', node: 'linux-x64', start: 'start.sh' },
]

const get = async (path: string) => {
  const res = await fetch(`https://nodejs.org/dist/${NODE}/${path}`)
  if (!res.ok) throw new Error(`Could not download ${path}: ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

let sums = ''
/** Downloads a file of Node once, and checks it against the published checksums every time. */
async function nodeFile(path: string) {
  const file = join(cache, `${NODE}-${path.replaceAll('/', '-')}`)
  const data = existsSync(file) ? readFileSync(file) : await get(path)
  const sum = createHash('sha256').update(data).digest('hex')
  if (!sums.split('\n').includes(`${sum}  ${path}`)) throw new Error(`The checksum of ${path} is wrong. Delete ${file} and try again.`)
  writeFileSync(file, data)
  return data
}

/** Takes one file out of a .tar.gz. */
function fromTar(tar: Buffer, name: string) {
  const text = (at: number, length: number) => tar.toString('utf8', at, at + length).split('\0')[0]
  for (let at = 0; at < tar.length && tar[at]; ) {
    const size = parseInt(text(at + 124, 12), 8)
    if (text(at, 100) === name) return tar.subarray(at + 512, at + 512 + size)
    at += 512 + Math.ceil(size / 512) * 512
  }
  throw new Error(`No ${name} in the archive.`)
}

const compress = promisify(deflateRaw) as (data: Buffer) => Promise<Buffer>

/** Writes a zip that keeps which files can be run, which Mac and Linux need. */
async function zip(entries: Entry[]) {
  const packed = await Promise.all(entries.map((e) => compress(e.data)))
  const now = new Date()
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()
  const files: Buffer[] = []
  const index: Buffer[] = []
  let at = 0
  entries.forEach((e, i) => {
    const name = Buffer.from(e.name)
    const shared = Buffer.alloc(26)
    shared.writeUInt16LE(20, 0)
    shared.writeUInt16LE(8, 4)
    shared.writeUInt16LE(time, 6)
    shared.writeUInt16LE(date, 8)
    shared.writeUInt32LE(crc32(e.data), 10)
    shared.writeUInt32LE(packed[i].length, 14)
    shared.writeUInt32LE(e.data.length, 18)
    shared.writeUInt16LE(name.length, 22)
    const end = Buffer.alloc(14)
    end.writeUInt32LE(((e.run ? 0o100755 : 0o100644) << 16) >>> 0, 6)
    end.writeUInt32LE(at, 10)
    // "Made by" 3 is Unix, so that the file mode counts.
    index.push(Buffer.from('PK\x01\x02'), Buffer.from([20, 3]), shared, end, name)
    files.push(Buffer.from('PK\x03\x04'), shared, name, packed[i])
    at += 30 + name.length + packed[i].length
  })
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

const FIRST_START: Record<string, string> = {
  windows: 'Unzip the whole folder first, then double-click start.cmd.\nIf Windows shows a warning, click "More info", then "Run anyway".',
  mac: 'Double-click start.command.\nIf the Mac blocks it, open System Settings > Privacy & Security and click\n"Open Anyway", then open it again.',
  linux: 'Run ./start.sh in a terminal in this folder.',
}

function texts(t: Target): Entry[] {
  const windows = t.name === 'windows'
  const file = (name: string, text: string, run = false): Entry => ({ name, data: Buffer.from(windows ? text.replaceAll('\n', '\r\n') : text), run })
  const cli = windows ? '.\\flowprobe' : './flowprobe'
  return [
    file('README.txt', `Flowprobe ${version}
Author: ${author}

A visual API flow tester that runs on your machine. Node is included, so there
is nothing to install.

START
${FIRST_START[t.name.split('-')[0]]}
The app opens at http://localhost:4455. Close the window to stop it.
If that port is taken, set the PORT environment variable to another one.

COMMAND LINE
${cli} list
${cli} run "Demo: event registration"

YOUR DATA
Everything is kept in the "data" folder here. To update, stop Flowprobe, unzip
the new version and copy your "data" folder into it.

Guide: https://github.com/raibann/flowprobe
License: MIT. See LICENSE, and node/LICENSE for Node.
`),
    ...(windows
      ? [
          file('start.cmd', '@echo off\ntitle Flowprobe\n"%~dp0node\\node.exe" "%~dp0scripts\\start.ts"\nif errorlevel 1 pause\n'),
          file('flowprobe.cmd', '@"%~dp0node\\node.exe" "%~dp0cli.ts" %*\n'),
        ]
      : [
          file(t.start, '#!/bin/sh\ncd "$(dirname "$0")" && exec ./node/node scripts/start.ts\n', true),
          file('flowprobe', '#!/bin/sh\nhere="$(cd "$(dirname "$0")" && pwd)"\nexec "$here/node/node" "$here/cli.ts" "$@"\n', true),
        ]),
  ]
}

mkdirSync(cache, { recursive: true })
const app = join(out, 'app')
execFileSync(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', app, '--emptyOutDir', '--logLevel', 'error'], { cwd: root, stdio: 'inherit' })

// Only files that Git knows, so nothing private in the folder can end up in a download.
const tracked = execFileSync('git', ['ls-files', 'server', 'shared'], { cwd: root, encoding: 'utf8' }).trim().split('\n')
const common: Entry[] = [
  ...[...tracked, 'cli.ts', 'mcp.ts', 'scripts/start.ts', 'package.json', 'LICENSE'].map((name) => ({ name, data: readFileSync(join(root, name)) })),
  ...inFolder(app, 'dist'),
  ...packages(),
]
rmSync(app, { recursive: true })

sums = (await get('SHASUMS256.txt')).toString()
for (const t of TARGETS) {
  const folder = `node-${NODE}-${t.node}`
  const windows = t.name === 'windows'
  // The Windows program is published on its own. The license comes from an archive.
  const tar = gunzipSync(await nodeFile(windows ? `node-${NODE}-linux-x64.tar.gz` : `${folder}.tar.gz`))
  const node: Entry[] = [
    { name: `node/node${windows ? '.exe' : ''}`, data: windows ? await nodeFile('win-x64/node.exe') : fromTar(tar, `${folder}/bin/node`), run: true },
    { name: 'node/LICENSE', data: fromTar(tar, `${windows ? `node-${NODE}-linux-x64` : folder}/LICENSE`) },
  ]
  const top = `flowprobe-${version}`
  const data = await zip([...texts(t), ...node, ...common].map((e) => ({ ...e, name: `${top}/${e.name}` })))
  const name = `${top}-${t.name}.zip`
  writeFileSync(join(out, name), data)
  console.log(`${name}  ${(data.length / 1e6).toFixed(0)} MB`)
}
