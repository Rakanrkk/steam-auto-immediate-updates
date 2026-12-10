# Auto Immediate Updates

A [Millennium](https://steambrew.app/) plugin for the Steam desktop client that automatically switches installed games using the global update setting (`Use global setting`) to **Immediately download updates**, while preserving manual **Only update when I launch it** exceptions.

Steam's global Download settings only offer *Let Steam decide when to update* and *Only update games on launch*. Games you haven't played recently get pushed into multi-day scheduled queues. This plugin uses Steam's native `SteamClient.Apps.SetAppAutoUpdateBehavior(appid, 2)` API after login and whenever new games are installed.

## Features

- Automatically scans all Steam libraries after account login (`ELoginState.Success`).
- Switches apps set to `Use global setting` (`0`) to `Immediately download updates` (`2`).
- Preserves apps manually set to `Only update this game when I launch it` (`1`).
- Optional toggle to also override apps manually set to `Let Steam decide when to update` (`3`).
- Watches `InstallFolderChanges` so newly installed games are updated immediately without restarting Steam.
- Bilingual UI (English / 简体中文) following the client language.

## Requirements

- [Millennium](https://docs.steambrew.app/users/getting-started/installation) `>= v3.4.0` (Windows / Linux)

## Installation

1. Download `rakanrkk.auto-immediate-updates.star` from [Releases](https://github.com/Rakanrkk/steam-auto-immediate-updates/releases) (or install via SteamBrew once listed).
2. Place the `.star` file into `<Steam>/millennium/plugins/`.
3. Restart Steam and enable **Auto Immediate Updates** under **Steam Settings → Millennium → Plugins**.

## Build from Source

```bash
npm install
npm run build
```

For a release package:

```bash
npm run build:release
```

---

## 简介（中文）

用于 Steam 桌面端插件框架 Millennium 的小工具。Steam 全局设置不提供“立即下载更新”，未常玩的游戏会被自动延后几天更新。本插件会在账号登录后及安装新游戏时，自动把“使用全局设置”的游戏切换为“立即下载更新”，同时保留你手动设为“仅在启动时更新”的例外。
