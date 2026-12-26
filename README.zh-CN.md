<p align="center"><img src="ui/brand.png" width="84" height="84" alt=""></p>
<h1 align="center">RESP Lens</h1>
<p align="center">Redis® 桌面客户端 · macOS（Apple 芯片）</p>
<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong>　｜　<a href="#从源码构建">从源码构建</a> · <a href="docs/releases/v0.1.0.zh-CN.md">v0.1.0 版本说明（未发布）</a></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/queue-dark.png">
  <img src="docs/images/queue-light.png" width="100%" alt="orders:pending 列表中同一条消息的 Python 字典原文和 JSON 预览">
</picture>
<p align="center">示例数据　·　<a href="docs/images/queue-light.png">浅色</a>　<a href="docs/images/queue-dark.png">深色</a>　<a href="docs/images/search.png">跨库搜索</a>　<a href="docs/images/welcome.png">首次启动</a></p>

## 核心功能

| 功能 | 说明 |
| --- | --- |
| 连接管理 | 用户名与密码认证、连接标识色、数据库备注。密码保存在 macOS 钥匙串。 |
| 键检索 | 键名分组、精确查询和跨库通配符搜索。 |
| 数据类型 | 字符串、列表、哈希、集合和有序集合。 |
| 值预览 | 原文、JSON、HEX，兼容 Python 字典和列表。 |
| 数据编辑 | 新建、重命名和删除键，编辑 UTF-8 值，管理过期时间（TTL）。 |
| 实例监控 | 每秒操作数、内存占用、连接数、CPU 使用率和总键数。 |

## 从源码构建

| 项目 | 环境 |
| --- | --- |
| 目标平台 | macOS（Apple 芯片，ARM64），简体中文界面 |
| 构建工具 | Xcode 命令行工具、Rust、Cargo |
| Rust 目标 | `aarch64-apple-darwin` 及对应标准库 |
| Redis 服务 | 独立实例，TCP 直连 |

**构建与启动**（项目根目录）

```sh
./scripts/build-mac.sh
open "build/RESP Lens.app"
```

本地构建采用临时签名，未经 Apple 公证。

## 限制与安全

- 仅支持明文 TCP 直连，适用于可信网络。不支持 TLS、SSH 隧道、Sentinel 发现或集群路由。
- 暂不支持编辑 Redis Stream。
- **写操作直接修改目标数据库。清空数据库会删除当前逻辑库的全部键，不受搜索条件限制，且无法撤销。**

## 项目与许可

[贡献指南](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [MIT 许可证](LICENSE) · [第三方许可与署名](THIRD_PARTY_NOTICES.txt)

RESP Lens 为独立开发的客户端，未经 Redis Ltd. 背书、支持或认证。Redis 是 Redis Ltd. 的注册商标，相关权利归 Redis Ltd. 所有。
