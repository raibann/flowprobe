#!/usr/bin/env node
/* The MCP server, for AI apps. It talks over stdin and stdout, so nothing here may print to stdout. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { openStore, type Store } from './server/db.ts'
import { mcpServer } from './server/mcp.ts'

const path = process.env.FLOWPROBE_DB || join(import.meta.dirname, 'data', 'flowprobe.db')
const { version } = JSON.parse(readFileSync(join(import.meta.dirname, 'package.json'), 'utf8')) as { version: string }

let store: Store | undefined
const open = () => {
  if (!store && !existsSync(path)) throw new Error(`No database at ${path}. Start the Flowprobe app once, or set FLOWPROBE_DB.`)
  return (store ??= openStore(path))
}

serveStdio(() => mcpServer(open, version), { onerror: (e) => console.error(e.message) })
