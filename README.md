# winc-favorites

类似 Notepad++ Favorites 的 [Winc](https://github.com/DEEIX-AI/Winc) 插件：收藏常用文件和文件夹，在侧边栏（或文件树下方）以树形列表常驻显示，支持自定义分组和显示名称，单击即可打开。

![收藏树侧边栏面板](docs/screenshots/panel.png)

## 插件

| 插件 | ID | 版本 | 说明 |
| --- | --- | --- | --- |
| [收藏树（Favorites）](plugins/favorites/README.md) | `kainning.favorites` | 3.0.0 | 文件和文件夹收藏树，分组与自定义名称，树形面板 |

与 Winc 市场里同类的 `devvv33.favorites` 的区别：本插件叫「收藏树」，支持分组与自定义显示名称、文件树下方的 section 面板，以及面板内的表单式编辑；详见[插件说明](plugins/favorites/README.md#与其他收藏插件的区别)。

## 安装

- **Winc 应用市场**：在 Winc 插件市场搜索「收藏树」安装（收录到 [Winc Registry](https://github.com/DEEIX-AI/winc-registry) 后可用）。
- **手动安装**：把本仓库的 `plugins/favorites/` 目录复制到 `%APPDATA%\winc\plugins\kainning.favorites\`，重启 Winc，在插件页面启用并批准权限（`node` 进程 + 文件读取）。

依赖：Node.js（`node` 在 PATH 中，Windows 平台）。

## 目录结构

```text
plugins/
└── favorites/
    ├── plugin.json       # Winc 插件清单（code 插件，v1 规范）
    ├── main.js           # 插件主进程（Node.js，JSON-RPC 与 Winc 通信）
    ├── README.md         # 插件说明：功能、用法、数据位置
    ├── LICENSE           # MIT 许可证（与根目录一致）
    └── icons/            # 星形图标
```

## 构建

推送 `v*` 标签（或手动触发 `Release` 工作流）后，GitHub Actions 会把 `plugins/favorites/main.js` 打成 Windows x64 / arm64 两个 ZIP 安装包并发布到 GitHub Release；`plugin.json` 的 `main.binaries` 列出安装包地址、大小和 sha256。ZIP 固定了文件时间戳，同一份源码重复构建出的字节一致，工作流里的校验步骤会核对清单与安装包。

## 许可证

[MIT](LICENSE)
