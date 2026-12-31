# Changelog

What changed in each version of Flowprobe, newest first.

## 0.5.0 (2026-12-31)

### Before you update

- 0.4.0 and earlier cannot open a flow that has a Flow block, or a flow file with one. Copy `data/flowprobe.db` if you may go back.

### Added

- A **Flow** block runs another flow, so steps such as a login are built only once. It passes values in, keeps the ones you choose, and shares cookies. The inner steps appear in the results, the history and reports, and exported files include the flows they run.
- A zip with the finished app, for Windows, Mac and Linux. With Node 24, `npm start` is all it needs.

## 0.4.0 (2026-12-31)

### Before you update

- This version adds a column to the database when it starts. Your flows and earlier runs stay as they are.

### Added

- A flow can run once for each row of a CSV or JSON file, whose columns set variables. Use the table button beside **Run flow**, or `--data` on the command line. The results, the history entry and the reports show every row.

## 0.3.0 (2026-12-31)

### Added

- API spec checks can be turned off for a whole collection, in its **⋯** menu.
- The command line can run several flows at once: give more names or files, a folder, or `--all`. They share one report and one exit code. `--jobs` sets how many run at the same time.

### Changed

- Names after `--file` are more files. Before, a flow name given together with `--file` was ignored; now the command stops with exit code 2 if there is no such file.

## 0.2.0 (2026-12-30)

### Before you update

- **Copy `data/flowprobe.db` if you may go back.** This version changes the database when it starts, and 0.1.0 can no longer save runs to it afterwards.
- **Flows that passed may fail.** Responses are now compared with the API spec, once a collection has its response schemas. Collections you imported earlier get them with **Sync with source**. Clear **Check the response against the API spec** under **Checks** to turn this off for a block.
- **Requests may be sent with cookies.** A request that expects `401` after a login may now succeed. Clear **Send and keep cookies** under **Request** for that block.
- Restart the MCP server if an AI app has it open.

### Added

- **Cookie sessions:** cookies are kept between the requests of a run and sent back as a browser does. Values such as a CSRF token can be saved from a cookie. The response lists the cookies it set, removed or could not set.
- **API spec checks:** responses are compared with the schemas of the imported OpenAPI or Swagger spec. The sync preview lists changed response schemas, and exported flow files include them, so CI makes the same checks.
- **Environments:** variables can have other values for servers such as Staging and Production. Choose one at the top right, or with `--env` on the command line. Results, history and reports show its name.
- **Retries:** a request can be sent again until its checks pass, with a wait between tries.
- Flow files accept `retry`, `skipSpec`, `skipCookies`, values for environments, and saves from a cookie. `validate` checks them.
- The MCP server can list environments and run a flow with one.

### Changed

- Flowprobe follows redirects itself, so cookies set on a redirect are kept.
- Cookie values are masked in history and reports.

## 0.1.0 (2026-12-22)

The first version.

- **Flows:** Request, Condition, Loop and Delay blocks on a canvas, with Success and Fail paths, and branches that run in order or in parallel.
- **Requests:** checks, values saved for later requests, and secret variables. Variables belong to one collection or to all of them, and are suggested while you type `{`.
- **Import:** OpenAPI 3, Swagger 2, Postman, cURL and flow files. Syncing shows a preview first and keeps your changes.
- **Editor:** Hand and Select tools, one click to line up blocks, colored JSON with **Format JSON**, and a settings panel you can resize.
- **Results:** run history, the last response of each block, and HTML, JUnit and JSON reports.
- **Command line:** list, run, export and validate flows, with exit codes for CI.
- **AI agents:** an MCP server, and a ready-made prompt for writing flows.
- **Docker:** an image and a Compose file that keep data in a volume.
- English and Khmer, and a documentation site.
