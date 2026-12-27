# Security

RESP Lens is a local desktop client with write access. Use a restricted database account for browsing and a separate disposable instance for development. Plain TCP does not encrypt database traffic.

Remembered passwords are stored in macOS Keychain. Other passwords are kept in memory for the current connection and cleared on disconnect. For password-protected connections, changing the host, port or username requires re-entering the password or explicitly switching to passwordless access.

Deleting a connection removes its local configuration, saved password, database notes and search history. Server data is unchanged.

Connection metadata, database notes and key search history can still identify private services. Do not share profile files, real keys, server addresses, tokens, passwords or screenshots of private data.

## Reporting a problem

Use the repository's private vulnerability reporting option if available. If no private channel is listed, ask a maintainer for one without posting the sensitive details. Include a minimal example with synthetic data, the app revision, affected platform and the impact.
