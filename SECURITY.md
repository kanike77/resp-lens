# Security

[简体中文](SECURITY.zh-CN.md)

RESP Lens is a local desktop client with write access. Use a restricted database account for browsing and a separate disposable instance for development.

## Connections and local data

TLS is optional per connection. It verifies the server certificate and hostname using macOS trust settings. A failed handshake stops the connection without falling back to plain TCP. Existing profiles default to plain TCP, which sends passwords and data unencrypted.

The host is stored in plain text. The host field accepts a hostname or IP address and rejects connection URIs when creating or editing a profile. A named user requires a password. Passwordless connections leave both fields blank.

Test Connection opens a temporary connection with the current form values and saves no profile or password. A write may succeed even if the response times out or the connection drops. Refresh the data before deciding whether to retry.

Remembered passwords are stored in macOS Keychain. Other passwords are kept in memory for the current connection and cleared on disconnect. Changing the host, port, TLS setting or username on a password-protected connection requires re-entering the password or explicitly switching to passwordless access.

Deleting a connection removes its local configuration, saved password, database notes and search history. Server data is unchanged.

Connection metadata, database notes and key search history can still identify private services. Do not share profile files, real keys, server addresses, tokens, passwords or screenshots of private data.

## Redis permissions

| Feature | Required access |
| --- | --- |
| Test Connection | `PING`. Database discovery and server metrics are optional. |
| Database list | `CONFIG GET databases` provides the database count. With only `INFO keyspace`, the list shows nonempty databases, or just `db0` if all are empty. |
| Key browsing and search | `SCAN` for browsing and wildcard searches, `TYPE` for key types and exact lookups. Databases other than `db0` also require `SELECT`. |
| Value previews | `TYPE`, `TTL` and the read commands for the selected data type. |
| Key counts and server metrics | `INFO keyspace` for counts and `INFO` for metrics. |
| Creating keys, editing values and removing expiry | `EVAL` and the commands called by each script. |
| Other writes | `RENAMENX` to rename, `DEL` to delete, `EXPIRE` to set expiry and `FLUSHDB` to clear a database. |

If both database discovery commands are denied, the database list stays empty even after authentication. Browsing does not require write permissions.

## Reporting a problem

Use the repository's private vulnerability reporting option if available. If no private channel is listed, ask a maintainer for one without posting the sensitive details. Include a minimal example with synthetic data, the app revision, affected platform and the impact.
