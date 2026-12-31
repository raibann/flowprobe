# Getting started

Flowprobe is a visual API tester. You put requests on a canvas, connect them, and run the whole flow. It stores everything in a local SQLite file.

## Download

You need Node 24 or later. Download `flowprobe-<version>.zip` from the [latest release](https://github.com/raibann/flowprobe/releases/latest) and unzip it. It is the same file for Windows, Mac and Linux, and the app in it is already built. Then open a terminal in its folder and run:

```sh
npm start
```

The app opens in your browser. Press Ctrl+C in the terminal to stop it.

Your flows are in the `data` folder. To update, stop Flowprobe, unzip the new version and copy your `data` folder into it.

## Install and start from the source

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
