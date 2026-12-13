# ContextOS

macOS 桌面应用。可在保存面板中自动采集运行中的 Google Chrome 普通窗口网页和 Finder 本地文件夹，支持手动添加网址、文件夹与本地资料文件，并按网页、文件夹、文件分组预览、去重、排除和移除。当前关闭面板会清空候选列表，原资料保持不变。

## 运行

在 Apple Silicon Mac 上使用 Node.js 22.12 及以上版本。

```bash
npm ci
npm run dev
```

## 权限与手动降级

- 单独点击 Chrome 或 Finder 的「采集」只对本次生效。点击「开始自动采集」后，每次打开保存面板都会采集两个来源。旧版本用户需重新确认一次。
- 首次访问对应来源时，macOS 可能会询问是否允许控制 Google Chrome 或 Finder。仅读取 Chrome 普通窗口的网页标题与 http/https 地址（跳过隐身窗口、内部页和含账号密码的链接）以及 Finder 窗口指向的本地目录路径，不会主动启动未运行的应用。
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
