# Contributing

Bug reports, ideas and pull requests are welcome on [GitHub](https://github.com/raibann/flowprobe).

## Report a problem

[Open an issue](https://github.com/raibann/flowprobe/issues) with the steps to repeat it, what you expected, and what happened. A small [flow file](./flow-file) helps. Exported files leave out secret variables, but check for private data in URLs and bodies before you attach one.

## Set up

You need Node 24 or later.

```sh
npm install
npm run dev
```

Open <http://localhost:4455>. The page updates while you edit `src`. The server restarts by itself after a change in `server` or `shared`, which stops any flow that is running.

To work without touching your own flows, set `FLOWPROBE_DB` to another file.

## Where things are

| Folder | Contents |
|---|---|
| `src` | The app, in React |
| `server` | The local server, the database and the demo API |
| `shared` | Code used by the app, server and command line: running flows, importing, syncing and checking |
| `cli.ts` | The command line |
| `mcp.ts` | The [MCP server](./mcp). Its tools are in `server/mcp.ts` |
| `scripts` | Packing the downloads, and what their start file runs |
| `tests` | Tests, run with Vitest |
| `docs` | This site, built with VitePress |

## Before a pull request

```sh
npm run typecheck
npm test
npm run docs:build
```

GitHub runs these on every pull request, builds the app and the Docker image, and runs the demo flow in a container.

- Keep a pull request to one change, and say why it is needed.
- Add a test when you change how something behaves.
- Text in the app needs a Khmer translation in `src/i18n.ts`. The type check fails without one. If you do not know Khmer, say so in the pull request.
- If you change the flow format, update `docs/flow-file.md`. The app copies it into the prompt for AI agents, and a test checks its example.

## Work on these docs

```sh
npm run docs:dev
```

Pages are Markdown files in `docs`. The menus are in `docs/.vitepress/config.ts`.

## Build the downloads

```sh
npm run pack
```

This writes a zip for each system to `release`. It downloads Node from nodejs.org the first time and checks it against the published checksums.

## License

Flowprobe is released under the [MIT License](https://github.com/raibann/flowprobe/blob/main/LICENSE).
