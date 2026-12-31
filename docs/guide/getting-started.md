# Getting started

Flowprobe is a visual API tester. You put requests on a canvas, connect them, and run the whole flow. It stores everything in a local SQLite file.

## Download

The [latest release](https://github.com/raibann/flowprobe/releases/latest) has a zip for each system. Node is included, so there is nothing to install.

| System | Zip | Start file |
|---|---|---|
| Windows | `windows` | `start.cmd` |
| Mac with an Apple chip | `mac-apple-chip` | `start.command` |
| Mac with an Intel chip | `mac-intel` | `start.command` |
| Linux (x64) | `linux` | `start.sh`, in a terminal |

Unzip the whole folder, then open the start file. The app opens in your browser. Close the window to stop it.

The files are not signed, so the first start may show a warning. On Windows, click **More info**, then **Run anyway**. On a Mac, open **System Settings → Privacy & Security** and click **Open Anyway**.

Your flows are in the `data` folder. To update, stop Flowprobe, unzip the new version and copy your `data` folder into it.

For the [command line](./command-line), use `.\flowprobe` on Windows or `./flowprobe` elsewhere, in place of `node cli.ts`.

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
