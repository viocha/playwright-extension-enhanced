# Playwright Extension Enhanced

基于 Microsoft Playwright Extension 0.7.0 开发的 Chrome Manifest V3 增强版。保留上游 Manifest 公钥，扩展 ID 固定为 `mmlmfjhmonkocbjadbfplnigmagldckm`。

## 上游来源

- 上游仓库：[microsoft/playwright](https://github.com/microsoft/playwright)
- 上游扩展目录：`packages/extension`
- 基准提交：[`38e4388d`](https://github.com/microsoft/playwright/commit/38e4388dba59ddd255f3394efd8b09b599795f6a)

## 功能

- 移除连接 Token 校验和 Token 配置依赖。
- 通过本机 Relay 连接 Playwright CLI / MCP。
- 连接时自动接管所有窗口中的可调试标签页。
- 连接握手页创建后自动切回原活动标签页，在后台完成握手；连接成功后自动关闭，失败时重新显示错误。
- 不创建 about:blank 作为默认控制目标，不自动移动用户标签页到 Tab Group。
- Session 存活期间自动接管新建或导航到可调试 URL 的标签页。
- 提供 `BrowserExtension.call` 通用 RPC，允许通过 CDP Session 调用 Chrome Extension API。
- 提供协议 v2 虚拟 CDP Browser/Page Session 适配。
- 独立跟踪 CDP Domain 订阅，隔离历史事件重放，并在最后一个 Session 退出时才关闭底层 Domain。

## 技术栈

- WXT 0.21
- React 19 + TypeScript
- Bun 1.4+
- Bun 内置 TypeScript 检查：`bun check`
- Playwright Test 1.66
- Playwright CLI 0.1.26（独立兼容性冒烟测试）
- Chromium New Headless

## 环境要求

- Bun 1.4 或更新版本
- Node.js 22 或更新版本（Playwright CLI 集成测试使用）
- Playwright 管理的 Chromium

## 安装

```powershell
bun install
bunx playwright install chromium
```

## 构建

```powershell
bun run build
```

唯一构建产物：`dist/chrome-mv3/`

WXT 负责 Manifest、Background Service Worker、HTML 页面、React UI 和资源打包。构建后会自动验证扩展 ID、Manifest V3、权限和入口文件。

在 `chrome://extensions` 中开启开发者模式，加载 `dist/chrome-mv3/`。

## 类型检查

```powershell
bun run typecheck
```

使用 Bun 内置 TypeScript 检查器，不调用 `tsc`。VS Code 仍可使用项目 TypeScript 依赖提供语言服务。

## 自动化测试

单元测试：

```powershell
bun run test:unit
```

全部 Headless Chromium 测试：

```powershell
bun run test:headless
```

Relay / Playwright SDK 集成测试：

```powershell
bun run test:integration
```

Playwright CLI 兼容性冒烟测试（单独运行）：

```powershell
bun run test:cli
```

常规测试（单元测试 + SDK Headless 测试）：

```powershell
bun run test
```

全部自动化测试（包含 CLI 兼容性测试）：

```powershell
bun run test:all
```

完整验证（类型检查 → 构建 → 全部自动化测试）：

```powershell
bun run verify
```

`test` 不执行构建或类型检查，需要先有 `dist/chrome-mv3/` 构建产物；完整流程使用 `verify`。

单元测试由 Bun 执行，Playwright Test 使用 Node.js 运行。所有自动化浏览器均使用 Headless 模式，不提供 headed 测试项目。SDK 集成测试通过 `chromium.connectOverCDP('extension://...')` 连接测试专用 Chromium Profile，验证 `BrowserExtension.call`、虚拟 CDP Session、Browser CDP Session 和事件路由。CLI 兼容性测试单独启动真实 `playwright-cli`，验证 attach、run-code 和 detach。测试使用独立临时 Profile，不触碰日常浏览器 Profile；结束后关闭浏览器并删除临时 Profile。

## 项目结构

```text
src/
├── entrypoints/
│   ├── background.ts
│   ├── connect.html
│   └── manage.html
├── ui/
│   ├── connect.tsx
│   ├── manage.tsx
│   └── ...
└── *.ts

public/
└── icons/

tests/
├── fixtures/
├── extension/
├── integration/
└── unit/

scripts/
└── verify-build.ts

wxt.config.ts
playwright.config.ts
tsconfig.json
```

## 通用扩展 API RPC

Playwright CLI 的 `run-code` 中可通过 CDP Session 调用扩展 API：

```typescript
async page => {
  const cdp = await page.context().newCDPSession(page);
  try {
    return await cdp.send('BrowserExtension.call', {
      method: 'tabs.query',
      args: [{}],
    });
  } finally {
    await cdp.detach();
  }
}
```

支持点分路径，例如：

- `tabs.query`
- `tabs.create`
- `windows.getAll`
- `cookies.getAll`
- `history.search`
- `bookmarks.getTree`
- `downloads.search`
- `storage.local.get`

`args` 是传给 API 的位置参数数组。对仅支持 callback 的 API，可传 `callback: true`。

## 权限与安全

Manifest 声明常用公开 Extension API 权限和 `<all_urls>` 主机权限。Chromium 不提供真正的“全权限”通配符；受保护页面、浏览器内部页面、浏览器策略、隐身模式授权和部分受限 API 仍由浏览器控制。

Token 校验已移除，连接授权依赖本机 Relay 的回环地址限制。不要将 Relay 暴露到局域网或公网；本机其他进程也可能尝试连接并获得浏览器数据访问能力。

建议只在独立浏览器 Profile 中使用。
