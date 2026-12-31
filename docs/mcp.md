# MCP

Flowprobe has a server for the [Model Context Protocol](https://modelcontextprotocol.io) (MCP). It lets an AI app, such as Claude Code, list, write, check and run your flows.

The server runs on your computer and uses the same database as the app. The app does not have to be open, but start it once first, so the database exists.

## Set up

You need Node 24 or later and the [Flowprobe folder](./guide/getting-started) with its packages installed. Use the full path of `mcp.ts` in that folder.

With a [download](./guide/getting-started#download), Node is included: use the full path of `node/node` in its folder, or `node/node.exe` on Windows, in place of `node`.

### Claude Code

```sh
claude mcp add --scope user flowprobe -- node "/path/to/flowprobe/mcp.ts"
```

### Other apps

Most apps have a settings file for MCP servers. Add this to it:

```json
{
  "mcpServers": {
    "flowprobe": {
      "command": "node",
      "args": ["/path/to/flowprobe/mcp.ts"]
    }
  }
}
```

On Windows, write the path with forward slashes, such as `C:/tools/flowprobe/mcp.ts`.

To use another database, set the `FLOWPROBE_DB` environment variable for the server.

## Try it

Open the AI app in the project of your API and ask:

```txt
Read this project's code and create a Flowprobe flow that tests the main path
through the API. Do not run it yet.
```

Reload Flowprobe in the browser to see the new flow. Set the variables that are red, unless a global variable already provides them, then run it there, or ask the agent to run it.

## Tools

| Tool | What it does | Effect |
|---|---|---|
| `list_flows` | Lists the flows and the status of their last run | Reads |
| `get_flow` | Returns a flow, without secret values | Reads |
| `get_flow_format` | Explains the [flow file format](./flow-file) | Reads |
| `validate_flow` | Checks a flow, and sends nothing | Reads |
| `create_flow` | Adds a flow as a new collection, with the flows it runs that are not there yet | Adds |
| `list_environments` | Lists the names of the environments | Reads |
| `run_flow` | Runs a flow, with an environment if you name one, and returns the result of each step | **Sends real requests** |
| `list_runs` | Lists the latest runs of a flow | Reads |
| `get_run` | Returns the result of an earlier run | Reads |

No tool changes or deletes a flow that already exists.

## Safety

::: warning
`run_flow` sends real requests, which can create, change or delete data in your API. Keep your AI app's approval question on for this tool, and use a test server.
:::

- Secret variables, authorization headers, and fields named like tokens or passwords are masked in results. Other data in requests and responses is shown to the AI app, so avoid running flows against real personal data.
- Set secret values in Flowprobe, not in the chat. The agent can run a flow that uses them without seeing them.
- `validate_flow` and `create_flow` can read a flow file from any folder that you can read.

## Limits

- Request and response bodies are cut after 2000 characters. The app shows more.
- The server does not work with the flows inside the [Docker](./guide/docker) container, which have their own database.
- A long flow can take more time than your AI app allows for one tool. Raise that limit in the app, or use the [command line](./guide/command-line).

## Without MCP

An agent that can run commands can use the [command line](./guide/command-line) instead. While the app is running, an agent in any folder can also check a flow file:

```sh
curl -s -X POST http://localhost:4455/api/flow-validate -H "Content-Type: application/json" --data-binary "@flow.json"
```
