# Flow file format

A guide for AI agents, and people, who write a `flow.json` that Flowprobe can open. The source is usually an OpenAPI, Swagger or Postman file plus a description of what to test. The exact types are in [`shared/types.ts`](https://github.com/raibann/flowprobe/blob/main/shared/types.ts).

## Steps

1. Read the API spec and the scenario. If the order of the requests is not clear, ask.
2. Write the file as described below.
3. Run `node cli.ts validate flow.json`, and fix it until there are no errors. This sends nothing.
4. Tell the user which variables need a value, and which response fields you could not confirm in the spec.

Do not run the flow unless the user asks. A run sends real requests, which can create, change or delete data.

To open the file, choose **Import → Flow file** in the app and drop it there. If Flowprobe already has the API, it asks whether to update that collection or add a new one.

## Example

Log in, save the token, then use it to create an order.

```json
{
  "flowprobe": 1,
  "name": "Create an order",
  "doc": {
    "parallel": false,
    "variables": [
      { "id": "v1", "key": "baseUrl", "value": "https://staging.example.com", "secret": false },
      { "id": "v2", "key": "email", "value": "tester@example.com", "secret": false },
      { "id": "v3", "key": "password", "value": "", "secret": true }
    ],
    "nodes": [
      { "id": "start", "type": "start", "position": { "x": 0, "y": 120 }, "data": { "kind": "start" } },
      {
        "id": "login", "type": "request", "position": { "x": 260, "y": 120 },
        "data": {
          "kind": "request",
          "name": "Log in",
          "folder": "Auth",
          "request": {
            "method": "POST",
            "url": "{{baseUrl}}/auth/login",
            "query": [],
            "headers": [],
            "body": { "mode": "json", "text": "{\n  \"email\": \"{{email}}\",\n  \"password\": \"{{password}}\"\n}", "fields": [] }
          },
          "checks": [{ "id": "c1", "source": "status", "path": "", "op": "eq", "value": "200" }],
          "saves": [{ "id": "s1", "variable": "accessToken", "source": "body", "path": "data.accessToken" }],
          "timeoutMs": 30000
        }
      },
      {
        "id": "create", "type": "request", "position": { "x": 550, "y": 120 },
        "data": {
          "kind": "request",
          "name": "Create order",
          "folder": "Orders",
          "request": {
            "method": "POST",
            "url": "{{baseUrl}}/orders",
            "query": [{ "id": "q1", "key": "notify", "value": "false", "enabled": true }],
            "headers": [{ "id": "h1", "key": "Authorization", "value": "Bearer {{accessToken}}", "enabled": true }],
            "body": { "mode": "json", "text": "{\n  \"reference\": \"{{$guid}}\",\n  \"quantity\": 2\n}", "fields": [] }
          },
          "checks": [
            { "id": "c1", "source": "status", "path": "", "op": "eq", "value": "201" },
            { "id": "c2", "source": "body", "path": "data.id", "op": "exists", "value": "" }
          ],
          "saves": [{ "id": "s1", "variable": "orderId", "source": "body", "path": "data.id" }],
          "timeoutMs": 30000
        }
      }
    ],
    "edges": [
      { "id": "e1", "source": "start", "sourceHandle": "out", "target": "login", "targetHandle": "in" },
      { "id": "e2", "source": "login", "sourceHandle": "success", "target": "create", "targetHandle": "in" }
    ]
  }
}
```

## Rules

- Write every field shown, even when it is empty. Every `id` must be unique in its list.
- `type` and `data.kind` of a block are the same.
- There is exactly one `start` block, and connections never form a circle.
- Place blocks about 290 apart from left to right, and rows about 320 apart. Position matters: when a port leads to several blocks, the top one runs first, with everything after it.
- Leave `parallel` as `false`, unless the branches do not need each other's values.
- Give every request a `folder`, which groups it in the sidebar. Use the tags of the spec or the modules of the code. `"Orders / Admin"` is a folder inside another. Without it, the folder comes from the URL.
- Leave out `ref`, `base` and `missing`, which the app uses to sync with an imported spec. Also leave out `responses` of a block and `schemas` of `doc`. An exported file has them, so responses can be checked against the spec without the app.

## Blocks

| Kind | Fields in `data`, besides `kind` and `name` | Ports for `sourceHandle` |
|---|---|---|
| `start` | none, and no `name` | `out` |
| `request` | `folder`, `request`, `checks`, `saves`, `timeoutMs`, and optionally `retry` | `success`, `fail` |
| `condition` | `left`, `op`, `right`, such as `"{{status}}"`, `"eq"`, `"paid"` | `true`, `false` |
| `loop` | `mode` (`count` or `list`), `source`, `item` | `each`, `done` |
| `delay` | `ms`, as text: `"500"` | `done` |
| `flow` | `flowId`, `inputs`, `saves`, see [Run another flow](#run-another-flow) | `success`, `fail` |

A loop runs what follows `each` once per item, then follows `done`. `source` is a count such as `"3"`, or a list such as `"{{orders}}"` or `"a, b, c"`. Inside the loop, `item` names the variable with the current item (`{{item.id}}`), and `{{index}}` starts at 0. A loop runs at most 1000 times.

A failed request marks the whole run as failed, even when its `fail` port is connected. To expect an error, check for it: a status check `eq` `401` makes the request succeed.

## Run another flow

Use a `flow` block only for steps that several flows share, such as a login. Otherwise, put the requests in the flow itself.

```json
{ "kind": "flow", "name": "Log in as admin", "flowId": "login",
  "inputs": [{ "id": "i1", "variable": "email", "value": "{{adminEmail}}" }],
  "saves": [{ "id": "s1", "variable": "adminToken", "from": "accessToken" }] }
```

- `flowId` is a key of `flows` in the main `doc`: `"flows": { "login": { "name": "Log in", "doc": { … } } }`. Each `doc` there has its own `nodes`, `edges`, `variables` and `parallel`. A flow in `flows` can run others, but all of them are listed in the main `doc`.
- The other flow starts with its own `variables`, and with `inputs` instead of the ones they name. It sees no other variables of the flow that runs it.
- Only the values in `saves` come back. `from` is the name in the other flow, and `variable` the name here. If there is no such value, the block fails.
- Cookies are shared, so a login with a session cookie needs no `saves`.
- When any step of the other flow fails, the block follows `fail`.
- Flows must not run each other in a circle.

On import, each flow in `flows` becomes a collection of its own. One from an exported file that is already there, with the same id, is used as it is and is not changed. In a file for the app or for MCP, `flowId` can also be the id of a flow that is already there. Leave it out of `flows` then. The command line only knows what is in the file.

## Requests

- `body.mode` is `none`, `json`, `text`, `urlencoded` or `form`. `json` and `text` use `text`. The other two use `fields`, with the same items as `headers`.
- `Content-Type` is added for you.
- `json` text is a string that holds JSON. Put quotes around a variable for text (`"{{name}}"`), and none to keep a number, list or object as it is (`{{quantity}}`).
- Files for uploads are chosen in the app. Add the form field with an empty value, and tell the user.

- Cookies are kept between requests on their own, so do not save a session cookie or write a `Cookie` header. Add `"skipCookies": true` to the `data` of a block that must be sent without the login, such as one that expects `401`.
- For work that finishes later, add `"retry": { "tries": 10, "waitMs": 1000 }` and a check for the final result. The request is sent again until every check passes. `tries` is 1 to 100 and counts the first one. Each try sends the whole request, so be careful with one that creates something.

## Checks and saved values

- A check has a `source` (`status`, `time` in ms, `body` or `header`), a `path`, an `op` and a `value`. `value` is always text.
- `op` is `eq`, `neq`, `contains`, `exists`, `missing`, `lt`, `gt` or `matches` (a regular expression).
- A save has a `variable`, a `source` (`body`, `header`, `status` or `cookie`) and a `path`. If there is no such value, the request fails.
- In `body`, a path looks like `data.items[0].id`, and an empty path is the whole body. In `header`, it is the header name, and in `cookie` the cookie name, such as `XSRF-TOKEN` for a CSRF header. Otherwise leave it empty.
- Add a status check to every request. Without one, any status below 400 passes.
- Once a request is linked to an imported spec, its responses are also checked against the spec. To turn that off for one that breaks the spec on purpose, add `"skipSpec": true` to its `data`.
- Take paths from the response schema in the spec. Do not guess.

## Variables

- Use them as `{{name}}` in URLs, query, headers, bodies, check values, and the fields of the other blocks. Do not use them in the `path` of a check or save.
- A variable comes from `variables`, from a save in a request or `flow` block that runs earlier, or from a loop.
- Add everything the user must provide to `variables`. Give keys, tokens and passwords `"secret": true` and an empty value. Never put a real secret in the file.
- A variable can have other values for environments: `"values": { "Staging": "https://staging.example.com" }`, next to `value`, which is the default. Add them only when the user names the environments. Leave them out for secrets.
- `baseUrl` includes `http://` or `https://` and has no slash at the end.
- Built in: `{{$guid}}`, `{{$timestamp}}`, `{{$isoTimestamp}}`, `{{$randomInt}}`. Postman's other `$random` variables do not exist here.
- Postman scripts are not run. Turn them into checks and saves.
