import { createRequire } from 'node:module';
import { chromium } from '@playwright/test';
import { closeHeadlessBrowser, extensionEndpointForProfile } from '../helpers/extension-relay';
import { test, expect, extensionBuildPath } from '../fixtures/extension';

process.env.PWTEST_EXTENSION_PATH = extensionBuildPath();
createRequire(import.meta.url)('../fixtures/headless-chrome-preload.cjs');

test('Playwright SDK uses the extension Relay for Browser API and virtual CDP sessions', async ({ extensionProfileDir }) => {
  test.setTimeout(90_000);

  let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
  try {
    browser = await chromium.connectOverCDP(extensionEndpointForProfile(extensionProfileDir), {
      timeout: 60_000,
      headers: {
        'x-playwright-extension-client-name': 'Playwright Extension SDK tests',
        'x-playwright-extension-tab-group': 'false',
      },
    });

    const context = browser.contexts()[0];
    if (!context)
      throw new Error('The extension Relay did not expose a browser context');

    const page = context.pages()[0] ?? await context.newPage();
    await page.setContent('<title>relay-sdk-integration-test</title><h1>Relay target</h1>');

    const sessionResults: Array<{ frameId: string; title: string }> = [];
    const eventCounts: number[] = [];

    for (let index = 0; index < 3; index++) {
      const cdp = await context.newCDPSession(page);
      let eventCount = 0;
      let resolveEvent!: () => void;
      let rejectEvent!: (error: Error) => void;
      const eventReceived = new Promise<void>((resolve, reject) => {
        resolveEvent = resolve;
        rejectEvent = reject;
      });
      const eventTimeout = setTimeout(
        () => rejectEvent(new Error('Runtime.consoleAPICalled timed out')),
        5_000,
      );
      const onConsole = () => {
        eventCount++;
        resolveEvent();
      };
      cdp.on('Runtime.consoleAPICalled', onConsole);

      try {
        await cdp.send('Runtime.enable');
        await cdp.send('Page.enable');
        const frameTree = await cdp.send('Page.getFrameTree');
        const evaluated = await cdp.send('Runtime.evaluate', {
          expression: 'console.log(' + JSON.stringify('relay-sdk-cdp-' + index) + '); document.title',
          returnByValue: true,
        });
        await eventReceived;
        await cdp.send('Runtime.disable');
        sessionResults.push({
          frameId: frameTree.frameTree.frame.id,
          title: evaluated.result.value,
        });
        eventCounts.push(eventCount);
      } finally {
        clearTimeout(eventTimeout);
        cdp.off('Runtime.consoleAPICalled', onConsole);
        await cdp.detach();
      }
    }

    const cdp = await context.newCDPSession(page);
    const extensionCall = <T>(method: string, args: unknown[]) =>
      cdp.send('BrowserExtension.call' as never, { method, args } as never) as Promise<T>;
    let tabs: chrome.tabs.Tab[] = [];
    let bookmarks: chrome.bookmarks.BookmarkTreeNode[] = [];
    let createdTab: chrome.tabs.Tab | undefined;
    let createdPage: import('@playwright/test').Page | undefined;

    try {
      tabs = await extensionCall<chrome.tabs.Tab[]>('tabs.query', [{}]);
      bookmarks = await extensionCall<chrome.bookmarks.BookmarkTreeNode[]>('bookmarks.getTree', []);

      const pageCreated = context.waitForEvent('page', { timeout: 10_000 });
      createdTab = await extensionCall<chrome.tabs.Tab>('tabs.create', [{ url: 'about:blank', active: false }]);
      createdPage = await pageCreated;
      const pageClosed = createdPage.waitForEvent('close');
      await extensionCall<void>('tabs.remove', [createdTab.id]);
      await pageClosed;
    } finally {
      if (createdTab?.id !== undefined) {
        await extensionCall<void>('tabs.remove', [createdTab.id]).catch(() => {});
      }
      await cdp.detach();
    }

    const browserCdp = await browser.newBrowserCDPSession();
    let browserVersion: { product: string };
    try {
      browserVersion = await browserCdp.send('Browser.getVersion');
    } finally {
      await browserCdp.detach();
    }

    expect(sessionResults).toHaveLength(3);
    expect(sessionResults.every(item => item.title === 'relay-sdk-integration-test')).toBe(true);
    expect(eventCounts).toEqual([1, 1, 1]);
    expect(tabs.length).toBeGreaterThan(0);
    expect(bookmarks.length).toBeGreaterThan(0);
    expect(createdPage).toBeDefined();
    expect(browserVersion.product).toBe('Chrome/Extension-Bridge');
    expect(await page.title()).toBe('relay-sdk-integration-test');
  } finally {
    await browser?.close().catch(() => {});
    await closeHeadlessBrowser(extensionProfileDir);
  }
});
