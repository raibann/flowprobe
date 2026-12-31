# Build a flow

## Collections and flows

A collection holds the requests of one API, and exactly one flow with the same name. Click **Import** to create one from a spec, or **New** to start with an empty one. Click its name in the sidebar to open its flow in a tab.

A flow can also use requests from other collections. Such a block names the collection it came from and keeps syncing with it. If the two APIs run at different addresses, the block gets its own address variable, such as `Auth_API_baseUrl`.

## Add and connect blocks

1. Click a request in the sidebar, or drag it onto the canvas. If the flow already has it, a click shows its block, and each further click shows the next one. To add it again, drag it or choose **Add to flow** in its **⋯** menu.
2. Drag a line from **Start** to the first request.
3. Drag from **Success** or **Fail** to the block that comes next.

The bar at the bottom adds the other blocks:

| Block | What it does |
|---|---|
| Request | Sends an HTTP request |
| Condition | Continues at True or False, depending on a value |
| Loop | Repeats the blocks after Each, a number of times or once per item in a list |
| Delay | Waits |
| Flow | Runs another flow, such as a shared login |
| Paste cURL | Turns a cURL command into a request |

## Set variables

Click the `{ }` icon in the sidebar to add variables, and use them as `{{name}}` in any field. There are two kinds:

- **Collection** variables belong to the collection that is open. Another collection can use the same name for a different value.
- **Global** variables work in every collection, which suits a value they share, such as an API key.

If both have the same name, the collection's own value is used. If that one is empty, the global value is. To share a variable you already have, click the globe next to it.

Type `{` to pick one from a list. Variables that still need a value are red. The lock marks a value as secret.

![Variables in the sidebar, with the interface in Khmer](../variables.png)

### Use environments

An environment is a set of values for another server, such as Staging or Production. Click **Default** at the top right, choose **Manage environments** and add them by name.

Then choose one from the same menu. The variables in the sidebar now show its values: type the ones that differ, and leave the others empty to use the default value. This works for collection and global variables, and secrets stay secret in every environment.

Runs use the environment you see at the top right. The history and reports show its name. After you switch, **Send** no longer uses values from the last run, such as an access token, so a token from one server is never sent to another.

::: warning
A variable without a value for the environment uses its default. Before you run against Production, check the variables that decide where requests go and who sends them.
:::

Deleting an environment also deletes its values in every collection.

These are built in: `{{$guid}}`, `{{$timestamp}}`, `{{$isoTimestamp}}` and `{{$randomInt}}`.

## Check responses and save values

Click a request block to open its settings.

- **Checks** say what you expect, such as a status that equals 200. Without a status check, any status of 400 or above fails.
- **Saved values** take something from the response, such as `data.accessToken`, for later blocks to use as `{{accessToken}}`.

**Send** runs only that block.

### Check responses against the API spec

Requests from an OpenAPI or Swagger spec check their responses without any work from you. When the spec has a JSON schema for the status that came back, the body must match it: required fields, types, allowed values, limits, and the formats date, date-time, UUID and email. Each difference is listed as a failed check, such as `API spec: data.items[0].price is a number`.

Fields that the spec does not mention are fine, unless it forbids them with `additionalProperties: false`. If the spec does not describe a body for the status, nothing is compared, and the response says so.

A difference makes the request fail, so it follows **Fail** and saves no values. To turn this off for one block, clear **Check the response against the API spec** under **Checks**.

If a spec is often out of date, turn the checks off for all requests of its collection: open the collection's **⋯** menu and clear **Check responses against the API spec**. This also applies to its requests in other flows and to exported flow files, and it stays that way after a sync.

A collection you imported with an older version has no response schemas yet. Choose **Sync with source** in its **⋯** menu to get them. The preview lists them before anything changes.

### Log in with cookies

Cookies work without any setup. When a response sets one, later requests in the same run send it back, so a login block is enough. As in a browser, a cookie only goes to the host and path it is for, until it expires, and one marked `Secure` needs https, except on `localhost`. Cookies set on a redirect count too.

The **Response** tab lists the cookies that a response set, removed, or tried to set but could not. **Sent request** shows the ones that were sent.

- Every run starts without cookies. **Send** uses those from the last run, unless you switched the environment.
- To test a request without the login, clear **Send and keep cookies** under **Request**. The block then sends no cookies from other blocks and keeps none for them.
- A `Cookie` header you write yourself wins over a kept cookie with the same name.
- Logging in again as another user replaces the first session, if both use the same cookie. Branches that run in parallel share their cookies.

Some APIs also want a CSRF token from a cookie in a header. Under **Save**, choose **from cookie**, enter its name, such as `XSRF-TOKEN`, and use the variable in the header. The value is URL-decoded, as web pages do.

### Wait for work that finishes later

Some APIs answer at once and finish the work later, such as a payment or an export. Under **Checks**, add a check for the result you wait for, such as `data.status` equals `done`, and set **Number of tries** to more than 1. The request is sent again, after the wait you choose, until every check passes. If the last try fails too, the block follows **Fail**.

A request that gets no answer is also tried again. Each try sends the whole request, so be careful with one that creates something.

![Saving values from a response, with the interface in Khmer](../request.png)

## Run another flow

When several flows start with the same steps, such as a login, build those steps once as a flow of their own. Then add a **Flow** block to the others and choose it under **Flow to run**.

- **Values it starts with** lists the variables of that flow. Leave one empty to use the value the flow has itself, or type another one, such as `{{email}}`. The flow does not see your other variables.
- **Values to keep** lists what the flow saves, such as `accessToken`. Later blocks use it as `{{accessToken}}`. Remove what you do not need, or type another name. This way you can log in twice and keep an `adminToken` and a `userToken`.

Good to know:

- The flow uses the environment of the run, and global variables as usual. Columns of a data file and `--var` also set its variables, unless the block sets them.
- Cookies are shared in both directions, so a login that sets a session cookie works without keeping any value.
- If any step of the flow fails, the block fails, keeps no values and follows **Fail**.
- The results, the history and reports show its steps as `Log in › POST login`. Click one in the results to see its request and response. The run is saved only for the flow you started.
- You can rename the flow at any time. If you delete it, blocks that run it fail until you choose another one. Flowprobe names those flows before it deletes anything.
- Flows cannot run each other in a circle. The list leaves out those that would, and a run that has one stops before it sends anything.

## How a flow runs

- Branches run from top to bottom. One finishes before the next starts, so later branches can use values that earlier ones saved. When a port leads to two or more blocks, a button at the top right lets you choose **Parallel** instead.
- A request follows **Success** when every check passes, otherwise **Fail**.
- Any failed block marks the run as failed, even if its Fail port is connected. To test for an expected error, add a status check such as "equals 401".
- If two branches lead to the same block, it runs once, when the first branch reaches it.

## Run with a data file

To test the same flow with different values, put them in a file and click the table button beside **Run flow**. The flow runs once for each row.

```csv
email,role,expectedStatus
ann@example.com,admin,201
bob@example.com,guest,403
,guest,422
```

The first line has the names of variables. Use them in your blocks as usual, such as `{{email}}`, also in a check: status equals `{{expectedStatus}}`.

- The values of a row are used instead of the ones in **Variables**. A variable that has no column keeps its value.
- An empty cell sends an empty text. To leave a value out and use the one in **Variables**, use a JSON file without that field.
- Values from a CSV file are text. If a JSON body needs a number, or `true`, use a JSON file: `[{"email": "ann@example.com", "age": 30}]`.
- CSV files can use commas, semicolons or tabs, and must be saved as UTF-8.
- A file can have up to 500 rows. They run one after the other, each with its own cookies and saved values.

The results list the rows beside their steps. Click a row to see it on the canvas. The whole file is one run in **History** and one report.

Values of secret variables, and of columns named like a password or token, are masked in the history and in reports. Other values are kept as they are.

## Move around the canvas

The grid button at the bottom left lines up all blocks: each branch gets its own row, and blocks without a line go to the bottom. The blocks still run in the same order.

| Key | Action |
|---|---|
| `H` | Hand: dragging moves the canvas |
| `V` | Select: dragging draws a box around blocks |
| Space | Moves the canvas in either mode |
| Ctrl+click | Adds one block to the selection (Cmd on a Mac) |
| `Delete` | Deletes the selected blocks, after asking |
| Ctrl+Z | Brings deleted blocks back, and undoes lining up |
| Ctrl+Enter | Runs the flow |
