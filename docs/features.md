# Features

## Flows

- Request, Condition, Loop and Delay blocks on a canvas
- Flow blocks that run another flow, so steps such as a login are built only once
- Success and Fail paths for every request
- Branches that run in order, or in parallel
- One click lines up all blocks without changing the order they run in
- Up to five flows running at once, also while their tab is closed
- One run for each row of a CSV or JSON file, to test a flow with many values
- Undo for deleted blocks

## Requests

- JSON, text, URL-encoded and form bodies, with file uploads
- Colored JSON, with formatting that leaves variables and long numbers as written
- Checks on status, response time, body and headers
- Automatic checks of each response against your OpenAPI or Swagger spec
- Requests that are sent again until their checks pass, for work that finishes later
- Environments, such as Staging and Production, that switch the values of variables with one click
- Values saved from a response for later requests
- Cookies kept between requests, for APIs that log in with a session
- Variables for one collection or for all of them, with suggestions while you type, and secrets that are masked in results

## Import

- OpenAPI 3, Swagger 2, Postman v2.0 and v2.1, and cURL
- Sync with a preview that keeps your checks, values and connections

More in [Import and sync](./guide/import-and-sync).

## Results

- Request, response and checks for every step
- History of the last 100 runs of each flow
- The last response of each block, kept until you send it again, with buttons to copy it
- HTML, JUnit and JSON reports
- A [command line](./guide/command-line) with exit codes for CI, which can run several flows at once and put them in one report

## Runs on your machine

- One local SQLite file, with no account
- One [download](./guide/getting-started#download) for Windows, Mac and Linux, or [Docker](./guide/docker)
- English and Khmer, with light and dark themes

## For AI agents

- An [MCP server](./mcp) that lets an AI app list, write, check and run flows
- A ready-made prompt that lets an agent write a flow from your API's code. See [AI agent](./ai-agent).
- A documented [flow file format](./flow-file), and a check that sends no requests

## Features by version

The version that added each main feature, newest first. The [changelog](https://github.com/raibann/flowprobe/blob/main/CHANGELOG.md) has the details, and what to know before you update.

### 0.5.0

- [Flow blocks](./guide/build-a-flow#run-another-flow) that run another flow
- [Download](./guide/getting-started#download) with the finished app, for Windows, Mac and Linux

### 0.4.0

- [Data files](./guide/build-a-flow#run-with-a-data-file): one run for each row of a CSV or JSON file

### 0.3.0

- [Several flows at once](./guide/command-line#run-several-flows) from the command line
- [API spec checks](./guide/build-a-flow#check-responses-against-the-api-spec) that can be turned off for a whole collection

### 0.2.0

- [Cookies](./guide/build-a-flow#log-in-with-cookies) kept between requests
- [API spec checks](./guide/build-a-flow#check-responses-against-the-api-spec) on each response
- [Environments](./guide/build-a-flow#use-environments), such as Staging and Production
- [Retries](./guide/build-a-flow#wait-for-work-that-finishes-later) until the checks of a request pass

### 0.1.0

- [Flows](./guide/build-a-flow) with Request, Condition, Loop and Delay blocks
- [Checks and saved values](./guide/build-a-flow#check-responses-and-save-values)
- [Variables](./guide/build-a-flow#set-variables), including secret and global ones
- [Import and sync](./guide/import-and-sync) for OpenAPI, Swagger and Postman, and import of cURL and flow files
- Run history, and HTML, JUnit and JSON reports
- [Command line](./guide/command-line) with exit codes for CI
- [MCP server](./mcp) and a [prompt for AI agents](./ai-agent)
- [Docker](./guide/docker) image and Compose file
- English and Khmer
