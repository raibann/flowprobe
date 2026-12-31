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
| `run` | Runs one or more flows by name or id, from files with `--file`, or every flow with `--all` |
| `export` | Writes a flow to a file, without secret values |
| `validate` | Checks a flow file without sending anything |

## Options

| Option | What it does |
|---|---|
| `--var name=value` | Sets a variable. Use it more than once for more variables. |
| `--env <name>` | Uses the values of an environment, such as `Staging`. Without it, the default values are used, whatever the app is set to. |
| `--data <file>` | Runs each flow once for every row of a `.csv` or `.json` file |
| `--report <file>` | Writes a report. The file name ends in `.json`, `.html` or `.xml` (JUnit). |
| `--all` | Runs every flow. Collections with nothing connected to Start are skipped. |
| `--file <path>` | Runs a flow file, or every `.json` file in a folder. More files can follow. |
| `--jobs <number>` | How many flows run at the same time, from 1 to 20. Without it, 5. |
| `--db <file>` | Uses another database file |

## Run several flows

```sh
node cli.ts run "Log in" "Create an order"
node cli.ts run --all --env Staging --report results.xml
node cli.ts run --file flows --report results.xml
```

The flows run side by side, up to five at a time. Each one is printed when it ends, followed by a list of all of them. Use `--jobs 1` if they would get in each other's way, for example because they change the same data.

All flows share one report and one exit code, which is 0 only when every flow passed. A JUnit report has a test suite for each flow. A JSON report has the flows in `flows`. The report of a single flow has not changed.

`--var` and `--env` apply to every flow. Each flow keeps its own saved values and cookies.

Names and files are checked first. If one cannot be used, nothing is sent and the exit code is 2.

## Run with a data file

```sh
node cli.ts run "Create an order" --data orders.csv --report results.xml
```

The flow runs once for each row, one row after the other. A row that fails does not stop the ones after it, and the exit code is 0 only when all rows passed. See [Run with a data file](./build-a-flow#run-with-a-data-file) for the format.

The values of a row are used before `--var`, the environment and the values in the flow. In a JUnit report, each row is a test suite of its own, such as `Create an order [row 2]`. With several flows, each of them runs with every row.

## Secrets in CI

Flows from the database also use your global variables. An exported file includes the global variables its flow uses, so it works on another computer. `run --file` and `validate` use only what is in the file.

An exported file includes the values of every environment, so `--env` also works with `--file`.

Exported files leave out secret values. Supply them with `--var`, or with an environment variable such as `FLOWPROBE_VAR_adminPassword`.

## Flows that run other flows

An exported file includes every flow that its blocks run, so it works on its own. `--var`, `--env` and `--data` also apply to them. Their steps are printed with the name of the block first, such as `Log in › POST login`.

## Exit codes

| Code | `run` | `validate` |
|---|---|---|
| 0 | Every flow passed | No errors |
| 1 | A flow failed or was stopped | The file has errors |
| 2 | Could not run | The file could not be read |
