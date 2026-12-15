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

## Restoring previous settings

When this account has saved policies, **Restore previous settings** turns off automatic scans for the plugin and restores the original update policy for installed games this plugin changed on the current account. Games that are no longer set to immediate updates are left alone. Unavailable games can be retried after reinstalling. Re-enable automatic scans when you want the plugin to apply its rules again.

Settings migrate from local storage to Millennium’s plugin configuration on first use. History starts with version 1.0.1. Changes made by earlier versions cannot be reconstructed.

Scan progress and failed reads or writes appear in the status field. Retry a partial restore with the same button. An empty history leaves automatic scans unchanged.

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

Run the mocked Steam and Millennium regression tests with `npm test` (Node.js 22.13+ or 24+). They do not require a running Steam client.

For a release package:

```bash
npm run build:release
```

---

## 简介（中文）

用于 Steam 桌面端插件框架 Millennium 的小工具。Steam 全局设置不提供“立即下载更新”，未常玩的游戏会被自动延后几天更新。本插件会在账号登录后及安装新游戏时，自动把“使用全局设置”的游戏切换为“立即下载更新”，同时保留你手动设为“仅在启动时更新”的例外。

当前账号有恢复记录时，点击“恢复之前的设置”会关闭插件的自动扫描，按当前账号恢复插件改动过且仍为“立即下载更新”的已安装游戏。未安装的游戏可在重装后再次恢复。首次运行会迁移旧版配置，恢复记录从 1.0.1 版开始，无法追溯旧版改动。状态栏会显示处理进度和失败数量，部分失败可再次点击恢复。
