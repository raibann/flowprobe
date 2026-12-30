# Data and security

- The database is `data/flowprobe.db`. Change it with `FLOWPROBE_DB`.
- Run history keeps the last 100 runs of each flow.
- The last response of each request block is kept until you send that block again. **Clear history** deletes it too.
- Run history, last responses and reports mask secret variables, authorization headers, cookies, and fields named like tokens or passwords. Other personal data in responses is stored as it is.
- The server only accepts connections from your computer, and rejects requests from other websites.

::: warning
Variables, including secret ones, are stored unencrypted in the database. Do not share or commit that file.
:::

Flowprobe has no login. Do not publish its port to a network.
