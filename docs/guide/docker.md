# Docker

```sh
docker compose up -d --build
```

Open <http://localhost:4455>. If that port is taken, set `PORT`, for example in a `.env` file with `PORT=4466`. Stop the app with `docker compose down`.

- Your data is kept in a Docker volume and survives restarts and rebuilds.
- Requests to `localhost` go to your computer, not to the container, so the same flows work with and without Docker. The API sees `host.docker.internal` as the host name, so a server that only accepts `localhost` must allow it. On Linux, the API must also listen on more than `127.0.0.1`.
- To run a flow from a terminal: `docker compose exec flowprobe node cli.ts run "Demo: event registration"`.

::: warning
`docker compose down -v` deletes everything saved in the container.
:::

## Bring in existing flows

The container starts with its own data. To use flows you made without Docker, stop that app and copy its database before you start the container for the first time:

```sh
docker compose build
docker compose run --rm -v "./data:/old:ro" flowprobe sh -c "cp /old/flowprobe.db* data/"
docker compose up -d
```

If you have already started the container, run `docker compose down -v` first.
