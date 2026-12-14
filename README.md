# ContextOS

macOS 桌面应用。可自动采集运行中的 Google Chrome 普通窗口网页和 Finder 本地文件夹，支持手动补充网址、文件夹与本地资料文件，填写快照名称和一句下一步备注后保存到本地。首页按创建时间倒序展示快照卡片，支持按名称与下一步搜索、改名、修改备注、只读查看快照资料清单和二次确认删除。

## 运行

在 Apple Silicon Mac 上使用 Node.js 22.12 及以上版本。

```bash
npm ci
npm run dev
```

## 数据存储与安全边界

- 快照数据保存在本机 `~/Library/Application Support/contextos/snapshots.json`，通过同目录临时文件原子替换写入。若文件格式损坏，应用会保留原文件并提示路径，不会自动清空。
- 快照仅记录网页链接、目录与文件路径、保存时的文件大小与修改时间以及备注。改名、修改备注或删除快照均只修改本地快照记录，不会改动或删除任何原始文件与目录。

## 权限与手动降级

- 首次点击「开始自动采集」时，macOS 会询问是否允许控制 Google Chrome 和 Finder。仅读取 Chrome 普通窗口的网页标题与 http/https 地址（跳过隐身窗口、内部页和含账号密码的链接）以及 Finder 窗口指向的本地目录路径，不会主动启动未运行的应用。
- 若拒绝授权或对应应用未运行，可在「系统设置 → 隐私与安全性 → 自动化」中开启后点击面板内的「重试」，也可直接手动添加网址、文件夹和本地文件。

## 测试与打包

```bash
npm run typecheck
npm test
npm run test:panel
npm run pack:mac
npm run check:mac
open "dist/mac-arm64/ContextOS.app"
```

应用使用本地临时签名，未公证。
