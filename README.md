<p align="center"><img src="ui/brand.png" width="84" height="84" alt=""></p>
<h1 align="center">RESP Lens</h1>
<p align="center">A Redis® desktop client for Apple silicon Macs</p>
<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>　｜　<a href="#build-on-macos">Build on macOS</a> · <a href="docs/releases/v0.1.0.md">v0.1.0 release notes (unreleased)</a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/queue-dark.png">
  <img src="docs/images/queue-light.png" width="100%" alt="A message in orders:pending shown as the original Python dictionary and as formatted JSON">
</picture>
<p align="center">Sample data　·　<a href="docs/images/queue-light.png">Light</a>　<a href="docs/images/queue-dark.png">Dark</a>　<a href="docs/images/search.png">Cross-database search</a>　<a href="docs/images/welcome.png">First launch</a></p>

## Features

| Feature | Scope |
| --- | --- |
| Connections | Username and password authentication, connection colors and database notes. Passwords are stored in macOS Keychain. |
| Key search | Grouped keys, exact lookups and cross-database pattern matching. |
| Data types | Strings, lists, hashes, sets and sorted sets. |
| Value previews | Text, JSON and hex views, with support for Python dictionaries and lists. |
| Editing | Key creation, renaming and deletion, UTF-8 value editing and expiry (TTL) controls. |
| Server metrics | Operations per second, memory use, connected clients, CPU usage and total key count. |

## Build on macOS

| Component | Environment |
| --- | --- |
| Platform | macOS on Apple silicon (ARM64), Simplified Chinese interface |
| Build tools | Xcode Command Line Tools, Rust and Cargo |
| Rust target | `aarch64-apple-darwin` and its standard library |
| Redis server | Standalone instance over TCP |

**Build and launch** (from the project root)

```sh
./scripts/build-mac.sh
open "build/RESP Lens.app"
```

Local builds are signed ad hoc and are not notarized by Apple.

## Limitations and data safety

- Connections use plain TCP on trusted networks. TLS, SSH tunnels, Sentinel discovery and cluster routing are unsupported.
- The editor does not support Redis streams.
- **Writes modify the target database directly. Clearing a database permanently deletes all keys in the selected logical database, regardless of the search filter.**

## Project and license

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt)

RESP Lens is an independent client. It is not endorsed, supported or certified by Redis Ltd. Redis is a registered trademark of Redis Ltd. Any rights therein are reserved to Redis Ltd.
