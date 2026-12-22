# AI agent <Badge type="warning" text="Coming soon" />

An AI agent inside Flowprobe is coming soon. Until then, you can use your own agent, such as Claude Code, in one of two ways:

- Connect it to Flowprobe with [MCP](./mcp). The agent can then add and run flows itself.
- Copy the prompt that Flowprobe prepares. This needs no setup, and is described below.

## Use the prompt

1. Start Flowprobe and click the sparkle button at the top right.
2. Say what to test, such as "log in, create an order, pay for it". Leave it empty to test the main path through your API.
3. Click **Copy prompt**, and give it to an agent that is open in the project of your API.
4. The agent reads the code, writes `flow.json`, and checks the file with Flowprobe. Keep the app running for this.
5. In Flowprobe, choose **Import → Flow file** and drop the file there.
6. Set the variables that are red, then click **Run flow**.

The prompt tells the agent not to run the flow, not to call your API, and not to copy secrets into the file. Read the flow before you run it, because a run sends real requests.

Opening a file always adds a new collection. It does not replace an earlier one.

## Start from a spec

If you have a spec but not the code, open the agent in the Flowprobe folder and ask:

```txt
Follow docs/flow-file.md. Create flow.json from openapi.yaml for this scenario:
log in, create an order, pay for it, then check that its status is "paid".
```

The agent follows the [flow file format](./flow-file).
