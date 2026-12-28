<h1 align="center"><img src="ui/brand.png" width="64" height="64" alt=""><br>RESP Lens</h1>
<p align="center">支持跨库搜索和 JSON 预览的 Redis® 桌面客户端，适用于搭载 Apple 芯片的 Mac。</p>
<p align="center"><a href="https://github.com/kanike77/resp-lens/releases/download/v0.1.0/RESP-Lens_0.1.0_macOS_arm64.dmg"><strong>下载 macOS 版</strong></a> · <a href="#下载安装">安装说明</a> · <a href="#从源码构建">源码构建</a> · <a href="README.md">English</a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/queue-dark.png">
  <img src="docs/images/queue-light.png" width="100%" alt="通过 TLS 连接查看 orders:pending 列表，将选中的 Python 字典预览为 JSON">
</picture>
<p align="center">示例数据 · <a href="docs/images/queue-light.png">浅色</a> · <a href="docs/images/queue-dark.png">深色</a> · <a href="docs/images/search.png">跨库搜索</a> · <a href="docs/images/welcome.png">首次启动</a></p>

## 下载安装

**Apple 芯片（ARM64） · macOS 11.0+ · Safari 15.4+ · 简体中文界面**

[下载 v0.1.0 安装包（DMG）](https://github.com/kanike77/resp-lens/releases/download/v0.1.0/RESP-Lens_0.1.0_macOS_arm64.dmg) · [SHA-256 校验文件](https://github.com/kanike77/resp-lens/releases/download/v0.1.0/SHA256SUMS.txt) · [发布说明](https://github.com/kanike77/resp-lens/releases/tag/v0.1.0)

**文件校验**　将 `RESP-Lens_0.1.0_macOS_arm64.dmg` 和同版本的 `SHA256SUMS.txt` 放在同一目录，运行 `shasum -a 256 -c SHA256SUMS.txt`。校验失败请勿安装。

**安装**　打开 DMG，将 **RESP Lens** 拖入「应用程序」，从「应用程序」启动。

**首次打开**　应用采用临时签名，未经 Apple 公证。macOS 可能阻止启动。仅在确认来源可信且校验通过后，参阅 [Apple 安全说明](https://support.apple.com/zh-cn/102445)。如系统提示应用已损坏或包含恶意软件，请停止安装。

## 核心功能

| 功&nbsp;能 | 说明 |
| --- | --- |
| 连接 | 用户名与密码认证、连接标识色、数据库备注。可按连接启用 TLS 和 macOS 钥匙串。 |
| 搜索 | 键名分组、精确查询和跨库通配符搜索。 |
| 类型 | 字符串、列表、哈希、集合和有序集合。 |
| 预览 | 原文、JSON、HEX，兼容 Python 字典和列表。 |
| 编辑 | 新建、重命名和删除键，编辑 UTF-8 值，管理过期时间（TTL）。 |
| 监控 | 每秒操作数、内存占用、连接数、CPU 使用率和总键数。 |

## 从源码构建

| 项&nbsp;目 | 环境 |
| --- | --- |
| 平台 | macOS 11.0+（Apple 芯片，ARM64） |
| 系统 WebKit | 对话框需要 Safari 15.4+，窄窗口自适应布局需要 Safari 16+ |
| 工具 | Xcode 命令行工具、Rust 1.92+、Cargo |
| 目标 | `aarch64-apple-darwin` 及对应 Rust 标准库 |
| 构建实测 | macOS 27.0、Rust 1.100.1、Cargo 1.100.1 |
| 服务端实测 | Redis® 7.2.7，单机模式，明文 TCP 和 TLS |

**构建与启动**（项目根目录）

```sh
./scripts/build-mac.sh
open "build/RESP Lens.app"
```

**打包 DMG**　运行 `./scripts/build-dmg.sh`，在 `build/` 下生成 DMG 和 `SHA256SUMS.txt`。打包另需 [uv](https://docs.astral.sh/uv/)，脚本通过 `uvx` 调用固定版本的 dmgbuild。

## 限制与安全

- TLS 按 macOS 信任设置校验服务器证书和主机名。明文 TCP 不加密密码和数据。
- 仅支持直连单机实例。不支持客户端证书、SSH 隧道、Sentinel 发现或集群路由。
- 数据库列表、实例指标和编辑功能受 [Redis 账号权限](SECURITY.zh-CN.md#redis-账号权限)限制。
- 暂不支持查看或编辑 Redis® Stream 条目。
- 完整加载上限为每个字符串或集合单项 8 MiB。超出时字符串仅显示部分内容，集合单项仅显示摘要。
- **写操作直接修改目标数据库。清空数据库会删除当前逻辑库的全部键，不受搜索条件限制，且无法撤销。**

## 项目与许可

[v0.1.0 版本说明](docs/releases/v0.1.0.zh-CN.md) · [贡献指南](CONTRIBUTING.md) · [安全说明](SECURITY.zh-CN.md) · [MIT 许可证](LICENSE) · [第三方许可与署名](THIRD_PARTY_NOTICES.txt)

RESP Lens 为独立开发的客户端，未经 Redis Ltd. 背书、支持或认证。Redis 是 Redis Ltd. 的注册商标，相关权利归 Redis Ltd. 所有。

Apple、Mac、macOS、Keychain 和 Xcode 均为 Apple Inc. 的商标。
