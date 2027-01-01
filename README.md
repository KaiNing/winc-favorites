# winc-favorites

类似 Notepad++ Favorites 的 [Winc](https://github.com/DEEIX-AI/Winc) 插件：收藏常用文件和文件夹，在侧边栏（或文件树下方）以树形列表常驻显示，支持自定义分组和显示名称，单击即可打开。

## 插件

| 插件 | ID | 版本 | 说明 |
| --- | --- | --- | --- |
| [收藏夹（Favorites）](plugins/favorites/README.md) | `kainning.favorites` | 2.0.0 | 文件和文件夹收藏夹，分组树形面板 |

## 安装

- **Winc 应用市场**：在 Winc 插件市场搜索「收藏夹 / Favorites」安装（收录到 [Winc Registry](https://github.com/DEEIX-AI/winc-registry) 后可用）。
- **手动安装**：把本仓库的 `plugins/favorites/` 目录复制到 `%APPDATA%\winc\plugins\kainning.favorites\`，重启 Winc，在插件页面启用并批准权限（`node` 进程 + 文件读取）。

依赖：Node.js（`node` 在 PATH 中，Windows 平台）。

## 目录结构

```text
plugins/
└── favorites/
    ├── plugin.json       # Winc 插件清单（code 插件，v1 规范）
    ├── main.js           # 插件主进程（Node.js，JSON-RPC 与 Winc 通信）
    ├── README.md         # 插件说明：功能、用法、数据位置
    ├── icons/            # 星形图标
    └── locales/          # 简体中文 / 英文界面文案
```

## 许可证

[MIT](LICENSE)
