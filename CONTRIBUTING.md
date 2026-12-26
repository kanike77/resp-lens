# Contributing to RESP Lens

Start with the [build instructions](README.md#build-on-macos). The app runs directly from the generated bundle. Use a disposable database with sample keys for development, especially when changing writes or expiry.

## Source map

| Path | Responsibility |
| --- | --- |
| [ui/](ui/) | Window layout, connection tree, search, value previews and editor dialogs |
| [src-tauri/src/main.rs](src-tauri/src/main.rs) | Application startup, Redis sessions and key operations |
| [src-tauri/src/profiles.rs](src-tauri/src/profiles.rs) | Connection metadata and macOS Keychain integration |
| [src-tauri/src/editor.rs](src-tauri/src/editor.rs) | Paged reads and value mutations |
| [src-tauri/src/metrics.rs](src-tauri/src/metrics.rs) | Server statistics |
| [scripts/build-mac.sh](scripts/build-mac.sh) | Native build, icon set, license files and ad hoc signing |

## Proposing a change

Describe the behavior you changed, the relevant macOS and database versions, and what you checked. For a UI change, a screenshot using synthetic data is helpful. If you change a dependency, include the corresponding lockfile and [notice](THIRD_PARTY_NOTICES.txt) updates.

Leave build products, connection files and machine-specific settings out of changes. See [Security](SECURITY.md) before reporting a sensitive issue.

Redis is a registered trademark of Redis Ltd. Any rights therein are reserved to Redis Ltd.
