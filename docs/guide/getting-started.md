# Getting started

Flowprobe is a visual API tester. You put requests on a canvas, connect them, and run the whole flow. It stores everything in a local SQLite file.

## Install and start

You need Node 24 or later.

```sh
git clone https://github.com/raibann/flowprobe.git
cd flowprobe
npm install
npm start
```

Open <http://localhost:4455>. If you would rather not install Node, use [Docker](./docker).

If port 4455 is taken, set the `PORT` environment variable to another one.

## Run the demo

On the first start there is a flow called **Demo: event registration**, with its own small API. Click **Run flow**, or press Ctrl+Enter. Each block turns green or red, and the results appear below the canvas.

![The Flowprobe canvas after a run, with the interface in Khmer](../overview.png)

The app is available in English and Khmer. Change the language at the top right.

## Next

- [Build a flow](./build-a-flow) of your own.
- [Import the spec](./import-and-sync) of your API.
