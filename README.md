# ContextOS

macOS 桌面应用。可多选本地文件，查看文件名和完整路径。关闭面板会清空列表，原文件保持不变。

## 运行

在 Apple Silicon Mac 上使用 Node.js 22.12 及以上版本。

```bash
npm ci
npm run dev
```

## 测试与打包

```bash
npm run typecheck
npm test
npm run pack:mac
npm run check:mac
open "dist/mac-arm64/ContextOS.app"
```

应用使用本地临时签名，未公证。
