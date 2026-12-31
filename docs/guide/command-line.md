# Command line

Run these in the Flowprobe folder.

```sh
node cli.ts list
node cli.ts run "Demo: event registration" --report results.xml
node cli.ts export "Demo: event registration" flow.json
node cli.ts validate flow.json
node cli.ts run --file flow.json --var baseUrl=https://staging.example.com
```

| Command | What it does |
|---|---|
| `list` | Shows the flows and their ids |
| `run` | Runs a flow by name or id, or from a file with `--file` |
| `export` | Writes a flow to a file, without secret values |
| `validate` | Checks a flow file without sending anything |

## Options

| Option | What it does |
|---|---|
| `--var name=value` | Sets a variable. Use it more than once for more variables. |
| `--env <name>` | Uses the values of an environment, such as `Staging`. Without it, the default values are used, whatever the app is set to. |
| `--report <file>` | Writes a report. The file name ends in `.json`, `.html` or `.xml` (JUnit). |
| `--db <file>` | Uses another database file |

## Secrets in CI

Flows from the database also use your global variables. An exported file includes the global variables its flow uses, so it works on another computer. `run --file` and `validate` use only what is in the file.

An exported file includes the values of every environment, so `--env` also works with `--file`.

Exported files leave out secret values. Supply them with `--var`, or with an environment variable such as `FLOWPROBE_VAR_adminPassword`.

## Exit codes

| Code | `run` | `validate` |
|---|---|---|
| 0 | Passed | No errors |
| 1 | Failed or stopped | The file has errors |
| 2 | Could not run | The file could not be read |
