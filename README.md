# Flowprobe

A visual API flow tester that runs on your machine. Put requests on a canvas, connect them, and run the whole flow. Everything is stored in a local SQLite file.

[របៀបប្រើប្រាស់ជាភាសាខ្មែរ](#khmer)

The full documentation is in [docs](docs/guide/getting-started.md). To read it as a website, run `npm run docs:dev`.

## Start

Download the zip for your system from the [latest release](https://github.com/raibann/flowprobe/releases/latest), unzip it and open its start file. Node is included. [More about the downloads](docs/guide/getting-started.md#download).

To run it from the source, you need Node 24 or later.

```
npm install
npm start
```

Open http://localhost:4455. A demo flow with its own small API is ready to run. Use `npm run dev` while changing the code.

## Docker

```
docker compose up -d --build
```

Open http://localhost:4455. If that port is taken, set `PORT`, for example in a `.env` file with `PORT=4466`. Stop it with `docker compose down`.

- Your data is kept in a Docker volume and survives restarts and rebuilds. `docker compose down -v` deletes it.
- Requests to `localhost` go to your computer, not to the container, so the same flows work with and without Docker. The API sees `host.docker.internal` as the host name; a server that only accepts `localhost` must allow it. On Linux, the API must also listen on more than `127.0.0.1`.
- The page can only be opened from this computer. Flowprobe has no login, so do not publish the port to a network.
- To run a flow from a terminal: `docker compose exec flowprobe node cli.ts run "Demo: event registration"`.

The container starts with its own data. To bring in flows you made without Docker, stop that app and copy its database before you start the container for the first time:

```
docker compose build
docker compose run --rm -v "./data:/old:ro" flowprobe sh -c "cp /old/flowprobe.db* data/"
docker compose up -d
```

If you have already started the container, run `docker compose down -v` first. It deletes everything saved in the container.

## Collections and flows

A collection holds the requests of one API and exactly one flow with the same name. Import a spec to create one, or start with an empty one. Click its name in the sidebar to open its flow in a tab.

A flow can also use requests from other collections: drag them onto the canvas, or click them. Such a block names the collection it came from and keeps syncing with it. If the two APIs run at different addresses, the block gets its own address variable, such as `Auth_API_baseUrl`. Deleting a collection deletes its flow and run history, but blocks in other flows stay.

Folders and requests have a **⋯** menu too: add to flow, rename, duplicate, move and delete. Syncing keeps these changes. Deleted requests can be brought back with **Restore deleted requests** in the collection's menu.

A run continues when you switch to another tab, or close the tab. Up to five flows can run at once.

## The canvas

The buttons at the bottom left choose what dragging the empty canvas does. **Hand** (`H`) moves it. **Select** (`V`) draws a box around blocks, which you can then move together or delete with the button at the top or the `Delete` key. Ctrl+click (Cmd on a Mac) adds one block at a time, and the space bar moves the canvas in either mode. The grid button lines up all blocks without changing the order they run in. Ctrl+Z brings deleted blocks back, and undoes lining up.

## How flows run

- Branches run from top to bottom: one finishes before the next starts, so later branches can use values saved by earlier ones. To start them all at once, choose **Parallel** with the branches button at the top right. The button appears once a port connects to two or more blocks.
- A request follows **Success** when every check passes, otherwise **Fail**. Without a status check, any status of 400 or above fails.
- Requests from an OpenAPI or Swagger spec also check that each response matches its schema in the spec. You can turn this off for each block under **Checks**, or for a whole collection in its **⋯** menu. For a collection you imported earlier, sync it once to get the schemas.
- Cookies that a response sets are sent with later requests in the same run, as in a browser. You can turn this off for each block under **Request**.
- To wait for work that finishes later, set **Number of tries** under **Checks**. The request is sent again until every check passes.
- JSON bodies and responses are shown in color. **Format JSON** indents a body and keeps variables and long numbers exactly as written. A mistake is shown with its line number.
- Any failed block marks the run as failed, even if its Fail port is connected. To test for an expected error, add a status check such as "equals 401".
- If two branches lead to the same block, it runs once, when the first branch reaches it.
- A **Flow** block runs another flow, such as a shared login. You choose the values it starts with and the ones to keep. Cookies are shared. Exported files include the flows they run.
- Use variables as `{{name}}`. Set them under the `{ }` icon in the sidebar, for one collection or as global ones for all of them. A collection's own value wins over a global one: ones that still need a value are red, and the lock marks a value as secret. Type `{` in a field to pick one from a list: arrow keys and Enter, or a click. In every field they are pink, or red when nothing sets them. **Environments**, at the top right, give a variable another value for Staging, Production and so on. Built in: `{{$guid}}`, `{{$timestamp}}`, `{{$isoTimestamp}}`, `{{$randomInt}}`.

## Importing and syncing

Import OpenAPI 3 or Swagger 2 (URL, file or pasted text), Postman collections (v2.0 or v2.1) or a cURL command. Syncing a collection shows a preview first. It then updates the linked blocks but keeps your saved variables, checks, edited values and connections. Blocks for removed endpoints stay, marked as removed.

Postman scripts are not run. Recreate them as checks and saved variables.

## Command line

```
node cli.ts list
node cli.ts run "Demo: event registration" --report results.xml
node cli.ts run "Demo: event registration" --env Staging
node cli.ts run --all --report results.xml
node cli.ts export "Demo: event registration" flow.json
node cli.ts validate flow.json
node cli.ts run --file flow.json --var baseUrl=https://staging.example.com
node cli.ts run --file flows --report results.xml
```

`run` takes several names or files, a folder of flow files, or `--all`. Up to five flows run at the same time, or as many as `--jobs` says. They share one report and one exit code, which is 0 only when all of them passed.

`--data users.csv` runs each flow once for every row of a CSV or JSON file.

Reports can be `.json`, `.html` or `.xml` (JUnit). Exit codes: 0 passed, 1 failed, 2 could not run.

Exported files leave out secret values. Supply them in CI with `--var` or an environment variable such as `FLOWPROBE_VAR_adminPassword`.

`validate` checks a flow file without sending anything: fields, connections, and variables that nothing sets. It exits with 1 if it finds an error.

## Writing flows with an AI agent

Importing a spec adds its requests, but does not connect them. An AI agent can write the connected flow for you.

Click the sparkle button at the top right, say what to test if you like, and copy the prompt. Give it to an agent that is open in the project of your API. It reads the code, writes `flow.json`, and checks the file with Flowprobe while the app is running. It is told not to run the flow.

If you only have a spec, open the agent in this folder instead:

```
Follow docs/flow-file.md. Create flow.json from openapi.yaml for this scenario:
log in, create an order, pay for it, then check that its status is "paid".
```

Then choose **Import → Flow file**, drop the file there, and set the variables that are red. The guide is in [docs/flow-file.md](docs/flow-file.md).

### MCP

Flowprobe also has an MCP server, so an AI app can list, write, check and run flows itself. For Claude Code:

```
claude mcp add --scope user flowprobe -- node "/path/to/flowprobe/mcp.ts"
```

`run_flow` sends real requests, so keep the approval question on for it. Other apps, the tools and the limits are in [docs/mcp.md](docs/mcp.md).

## Data and security

- The database is `data/flowprobe.db`. Change it with `FLOWPROBE_DB`, and the port with `PORT`.
- Collection and global variables, including ones marked secret, are stored unencrypted in that file. Do not share or commit it.
- Run history, the last response of each block, and reports mask secret variables, authorization headers, and fields named like tokens or passwords. Other personal data in responses is stored as it is.
- The server only accepts connections from this computer (with Docker, through the port setting in `compose.yaml`) and rejects requests from other websites.

<a id="khmer"></a>

## របៀបប្រើប្រាស់ (ភាសាខ្មែរ)

Flowprobe គឺជាកម្មវិធីសម្រាប់តេស្ត API តាមរូបភាព ដែលដំណើរការលើកុំព្យូទ័ររបស់អ្នកផ្ទាល់។ អ្នកដាក់សំណើ (request) លើផ្ទាំងការងារ ភ្ជាប់វាជាមួយគ្នា រួចដំណើរការលំហូរ (flow) ទាំងមូលតែម្ដង។ ទិន្នន័យទាំងអស់រក្សាទុកក្នុងឯកសារ SQLite លើកុំព្យូទ័ររបស់អ្នក។

![ផ្ទាំងការងាររបស់ Flowprobe បន្ទាប់ពីដំណើរការលំហូរ](docs/overview.png)

### 1. ដំឡើង និងបើកកម្មវិធី

ត្រូវការ Node 24 ឡើងទៅ។

```
npm install
npm start
```

បន្ទាប់មកបើក http://localhost:4455 ក្នុង browser។ ពេលបើកលើកដំបូង មានលំហូរគំរូមួយសម្រាប់សាកល្បង។ ដើម្បីប្ដូរភាសា ចុចរូបតំណាងភាសានៅខាងស្ដាំផ្នែកលើ។

**ប្រើជាមួយ Docker៖** មិនចាំបាច់ដំឡើង Node ទេ។

```
docker compose up -d --build
```

ទិន្នន័យរក្សាទុកក្នុង Docker volume ហើយនៅដដែលពេលបើកឡើងវិញ។ សំណើទៅ `localhost` ទៅដល់កុំព្យូទ័ររបស់អ្នក។ បិទវាដោយ `docker compose down`។ កុំប្រើ `docker compose down -v` ព្រោះវាលុបទិន្នន័យ។

### 2. បង្កើត ឬនាំចូលបណ្ដុំ

បណ្ដុំ (collection) មួយផ្ទុកសំណើរបស់ API មួយ និងមានលំហូរតែមួយគត់។

- ចុច **នាំចូល** ដើម្បីយកសំណើពី OpenAPI, Swagger ឬ Postman។ បញ្ចូល URL ជ្រើសរើសឯកសារ ឬបិទភ្ជាប់អត្ថបទ ចុច **មើលជាមុន** រួចចុច **នាំចូល**។ Postman ប្រើបានតែឯកសារ ឬអត្ថបទ។
- ចុច **ថ្មី** ដើម្បីបង្កើតបណ្ដុំទទេ។

![ផ្ទាំងនាំចូលសំណើ](docs/import.png)

ចុច **⋯** ក្បែរបណ្ដុំ ថត ឬសំណើ ដើម្បីប្ដូរឈ្មោះ ចម្លង ផ្លាស់ទី ឬលុប។ សំណើដែលបានលុបអាចយកមកវិញបាន ដោយជ្រើសរើស **ស្ដារសំណើដែលបានលុប** ក្នុងម៉ឺនុយរបស់បណ្ដុំ។

### 3. បង្កើតលំហូរ

1. ចុចឈ្មោះបណ្ដុំ ដើម្បីបើកលំហូររបស់វាជាផ្ទាំង (tab)។
2. ចុចសំណើ ឬអូសវាដាក់លើផ្ទាំងការងារ។ អ្នកក៏អាចប្រើសំណើពីបណ្ដុំផ្សេងបានដែរ។
3. អូសខ្សែពី **ចាប់ផ្ដើម** ទៅសំណើទីមួយ រួចពី **ជោគជ័យ** ឬ **បរាជ័យ** ទៅប្លុកបន្ទាប់។
4. ប្រើរបារខាងក្រោមដើម្បីបន្ថែម **លក្ខខណ្ឌ** **រង្វិលជុំ** **ពន្យារពេល** **លំហូរ** ឬ **បិទភ្ជាប់ cURL**។

### 4. កំណត់អថេរ

ចុចរូបតំណាង `{ }` ក្នុងរបារចំហៀង ដើម្បីបន្ថែមអថេរ ដូចជា `baseUrl`។ ប្រើវាក្នុងសំណើជា `{{baseUrl}}`។ អថេរដែលមិនទាន់មានតម្លៃបង្ហាញជាពណ៌ក្រហម។ ចុចរូបសោរ សម្រាប់ពាក្យសម្ងាត់ និង token ដើម្បីលាក់វាក្នុងប្រវត្តិ របាយការណ៍ និងឯកសារនាំចេញ។

![ការកំណត់អថេរ](docs/variables.png)

### 5. ត្រួតពិនិត្យ និងរក្សាទុកតម្លៃ

ចុចប្លុកសំណើមួយ ដើម្បីបើកការកំណត់របស់វា៖

- **សំណើ**៖ កែ method, URL, headers និង body។
- **ត្រួតពិនិត្យ**៖ កំណត់លទ្ធផលដែលរំពឹងទុក ដូចជាលេខកូដស្ថានភាពស្មើនឹង 200។
- **រក្សាទុក**៖ យកតម្លៃពីចម្លើយតប ដូចជា `accessToken` ទៅប្រើក្នុងប្លុកបន្ទាប់ជា `{{accessToken}}`។
- **ចម្លើយតប**៖ មើលចម្លើយពី API។

ចុច **ផ្ញើ** ដើម្បីសាកល្បងតែប្លុកនោះ។

![ការរក្សាទុកតម្លៃពីចម្លើយតប](docs/request.png)

### 6. ដំណើរការ និងមើលលទ្ធផល

ចុច **ដំណើរការលំហូរ** ឬចុច Ctrl+Enter។ លទ្ធផលបង្ហាញនៅខាងក្រោម ហើយអ្នកអាចទាញយករបាយការណ៍ជា HTML, JUnit ឬ JSON។ ដំណើរការ 100 ចុងក្រោយរក្សាទុកក្នុង **ប្រវត្តិ**។

ពេលចំណុចមួយភ្ជាប់ទៅប្លុកពីរ ឬច្រើន ប៊ូតុង **សាខា** បង្ហាញនៅខាងស្ដាំផ្នែកលើ។ ជ្រើសរើស **ពីលើចុះក្រោម** ដើម្បីដំណើរការម្ដងមួយសាខា ឬ **ស្របគ្នា** ដើម្បីចាប់ផ្ដើមព្រមគ្នា។

### 7. ធ្វើសមកាលកម្ម ពេល API ផ្លាស់ប្ដូរ

ចុច **⋯** ក្បែរឈ្មោះបណ្ដុំ រួចជ្រើសរើស **ធ្វើសមកាលកម្មជាមួយប្រភព**។ អ្នកនឹងឃើញអ្វីដែលបានផ្លាស់ប្ដូរជាមុនសិន។ អថេរ ការត្រួតពិនិត្យ តម្លៃដែលបានកែ និងការតភ្ជាប់របស់អ្នកនៅដដែល។

> **ចំណាំ៖** ពាក្យសម្ងាត់រក្សាទុកក្នុង `data/flowprobe.db` ដោយមិនមានការអ៊ិនគ្រីប។ កុំចែករំលែកឯកសារនេះ។

## Author

Raibann

## License

[MIT](LICENSE)
