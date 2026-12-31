# Import and sync

## Import

Click **Import** in the sidebar. You can import:

- OpenAPI 3 or Swagger 2, from a URL, a file or pasted text
- Postman collections, v2.0 or v2.1, from a file or pasted text
- [Flow files](#flow-files)

To add one request from a cURL command, use **Paste cURL** below the canvas.

![The import dialog, with the interface in Khmer](../import.png)

Importing a spec adds the requests to the sidebar. It does not connect them: [build the flow](./build-a-flow) yourself, or [let an AI agent write it](../ai-agent).

Postman scripts are not run. Recreate them as checks and saved values.

## Sync

When the API changes, open the **⋯** menu of the collection and choose **Sync with source**. You see a preview before anything changes.

Syncing updates the linked blocks but keeps your saved values, checks, edited values and connections. Blocks for endpoints that no longer exist stay, marked as removed.

The preview also shows which response schemas changed. After the sync, [responses are checked](./build-a-flow#check-responses-against-the-api-spec) against the new ones.

Requests you renamed, moved, duplicated or deleted stay that way. To bring deleted ones back, choose **Restore deleted requests** in the same menu.

## Flow files

To share one flow, open the **⋯** menu of its collection and choose **Export flow file**. Secret values are left out.

To open one, choose **Import → Flow file** and drop the file there, or click to choose it. Mistakes in the file are listed before you import it. It becomes a collection, with its requests in folders. To put it into a collection you already have, open that collection's menu and choose **Import requests → Flow file**.

## Import an API you already have

Both kinds of import look for a collection with the same address, name or endpoints, and ask before they add a second one.

- **A spec** updates the requests of that collection. If the collection came from a flow file, the spec's requests take the place of those from the file. The blocks stay and are linked to them.
- **A flow file** replaces the blocks. The requests and the values of your variables stay. Ctrl+Z brings the old blocks back.

So the order does not matter: import the spec and the flow file of one API, and you get one collection.

If you add a new collection anyway and the name is taken, it gets a number. The format is described in [Flow file format](../flow-file).
