<h1 align="center"><img src="ui/brand.png" width="64" height="64" alt=""><br>RESP Lens</h1>
<p align="center">A Redis® desktop client for Apple silicon Macs with cross-database search and JSON previews.</p>
<p align="center"><a href="https://github.com/kanike77/resp-lens/releases/download/v0.1.0/RESP-Lens_0.1.0_macOS_arm64.dmg"><strong>Download for macOS</strong></a> · <a href="#installation">Installation</a> · <a href="#build-on-macos">Build</a> · <a href="README.zh-CN.md">中文文档</a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/queue-dark.png">
  <img src="docs/images/queue-light.png" width="100%" alt="The orders:pending list over TLS, with a Python dictionary previewed as JSON">
</picture>
<p align="center">Sample data · <a href="docs/images/queue-light.png">Light</a> · <a href="docs/images/queue-dark.png">Dark</a> · <a href="docs/images/search.png">Search</a> · <a href="docs/images/welcome.png">First launch</a></p>

## Installation

**Apple silicon (ARM64) · macOS 11.0+ · Safari 15.4+ · Simplified Chinese UI**

[Download v0.1.0 (DMG)](https://github.com/kanike77/resp-lens/releases/download/v0.1.0/RESP-Lens_0.1.0_macOS_arm64.dmg) · [SHA-256 checksum](https://github.com/kanike77/resp-lens/releases/download/v0.1.0/SHA256SUMS.txt) · [GitHub Release](https://github.com/kanike77/resp-lens/releases/tag/v0.1.0)

**Verify the download** with `shasum -a 256 -c SHA256SUMS.txt` in the directory containing `RESP-Lens_0.1.0_macOS_arm64.dmg` and `SHA256SUMS.txt` from the same release. Stop if verification fails.

**Install** by opening the DMG and dragging **RESP Lens** into **Applications**. Launch it from Applications.

**First launch** may be blocked by macOS. The app is signed ad hoc and has not been notarized by Apple. Follow [Apple’s guidance](https://support.apple.com/en-us/102445) only if you trust the source and the checksum matches. Stop if macOS reports damage or malware.

## Features

| Feature | Scope |
| --- | --- |
| Connections | Username and password authentication, optional TLS and macOS Keychain storage, connection colors and database notes. |
| Search | Key grouping, exact lookups and cross-database wildcard searches. |
| Types | Strings, lists, hashes, sets and sorted sets. |
| Previews | Text, JSON and hex views, with support for Python dictionaries and lists. |
| Editing | Key creation, renaming and deletion, UTF-8 value editing and expiry (TTL) controls. |
| Metrics | Operations per second, memory use, connected clients, CPU usage and total key count. |

## Build on macOS

| Item | Environment |
| --- | --- |
| Platform | macOS 11.0+ on Apple silicon (ARM64) |
| System WebKit | Safari 15.4+ for dialogs, Safari 16+ for compact layouts |
| Tools | Xcode Command Line Tools, Rust 1.92+ and Cargo |
| Target | `aarch64-apple-darwin` and its Rust standard library |
| Tested build | macOS 27.0, Rust 1.100.1 and Cargo 1.100.1 |
| Server | Tested with standalone Redis® 7.2.7 over plain TCP and TLS |

**Build and launch** (from the project root)

```sh
./scripts/build-mac.sh
open "build/RESP Lens.app"
```

**DMG packaging** requires [uv](https://docs.astral.sh/uv/). Run `./scripts/build-dmg.sh` to build the app and generate the DMG and `SHA256SUMS.txt` in `build/`. The script uses `uvx` to run dmgbuild 2.0.0 (Python 3.11+).

## Limitations and data safety

- TLS verifies the server certificate and hostname using macOS trust settings. Plain TCP sends passwords and data unencrypted.
- Standalone servers only. Client certificates, SSH tunnels, Sentinel discovery and cluster routing are unsupported.
- [Redis permissions](SECURITY.md#redis-permissions) affect database discovery, metrics and editing.
- Redis® Stream entries cannot be viewed or edited.
- Full previews are limited to 8 MiB per string or collection entry. Larger strings show a partial preview and larger entries show a summary.
- **Writes modify the target database directly. Clearing a database permanently deletes all keys in the selected logical database, regardless of the search filter.**

## Project and license

[v0.1.0 release notes](docs/releases/v0.1.0.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt)

RESP Lens is an independent client. It is not endorsed, supported or certified by Redis Ltd. Redis is a registered trademark of Redis Ltd. Any rights therein are reserved to Redis Ltd.

Apple, Mac, macOS, Keychain and Xcode are trademarks of Apple Inc.
