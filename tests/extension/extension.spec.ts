import { test, expect } from '../fixtures/extension';

test('loads the Manifest V3 service worker with browser APIs', async ({ extensionWorker }) => {
  const state = await extensionWorker.evaluate(() => {
    const manifest = chrome.runtime.getManifest();
    return {
      version: manifest.version,
      manifestVersion: manifest.manifest_version,
      debuggerApi: typeof chrome.debugger?.attach,
      tabsApi: typeof chrome.tabs?.query,
      storageApi: typeof chrome.storage?.local?.get,
    };
  });

  expect(state.version).toBe('0.7.0.1');
  expect(state.manifestVersion).toBe(3);
  expect(state.debuggerApi).toBe('function');
  expect(state.tabsApi).toBe('function');
  expect(state.storageApi).toBe('function');
});

test('chrome.debugger attaches to a tab and executes CDP commands', async ({ extensionContext, extensionWorker }) => {
  const page = await extensionContext.newPage();
  await page.goto('data:text/html,<title>extension-cdp-test</title>');
  await page.bringToFront();

  const tabId = await extensionWorker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id === undefined)
      throw new Error('Active test tab was not found');
    return tab.id;
  });

  const title = await extensionWorker.evaluate(async tabId => {
    const attach = () => new Promise<void>((resolve, reject) => {
      chrome.debugger.attach({ tabId }, '1.3', () => {
        const error = chrome.runtime.lastError;
        if (error)
          reject(new Error(error.message));
        else
          resolve();
      });
    });

    const evaluate = () => new Promise<string>((resolve, reject) => {
      chrome.debugger.sendCommand(
        { tabId },
        'Runtime.evaluate',
        { expression: 'document.title', returnByValue: true },
        response => {
          const error = chrome.runtime.lastError;
          if (error) {
            reject(new Error(error.message));
            return;
          }
          resolve((response as { result: { value: string } }).result.value);
        },
      );
    });

    const detach = () => new Promise<void>((resolve, reject) => {
      chrome.debugger.detach({ tabId }, () => {
        const error = chrome.runtime.lastError;
        if (error)
          reject(new Error(error.message));
        else
          resolve();
      });
    });

    await attach();
    try {
      return await evaluate();
    } finally {
      await detach();
    }
  }, tabId);

  expect(title).toBe('extension-cdp-test');
});

test('management page renders the disconnected state', async ({ extensionPage, extensionId }) => {
  await extensionPage.goto(`chrome-extension://${extensionId}/manage.html`);
  await expect(extensionPage.getByText(/No clients are connected/)).toBeVisible();
});

test('connection page stays in the background and becomes visible when connection fails', async ({ extensionContext, extensionWorker, extensionId }) => {
  await extensionWorker.evaluate(() => chrome.runtime.id);
  const originalPage = await extensionContext.newPage();
  await originalPage.goto('data:text/html,<title>original-tab</title>');
  const originalUrl = originalPage.url();

  const connectPage = await extensionContext.newPage();
  await connectPage.addInitScript(() => {
    type TestWindow = Window & {
      resolveConnect?: (response: { success: boolean, error: string }) => void;
    };
    const testWindow = window as TestWindow;
    const runtime = chrome.runtime as unknown as {
      sendMessage: (message: { type?: string }, ...args: unknown[]) => Promise<unknown>;
    };
    const sendMessage = runtime.sendMessage.bind(chrome.runtime);
    runtime.sendMessage = (message, ...args) => {
      if (message.type === 'connect')
        return new Promise(resolve => testWindow.resolveConnect = resolve);
      return sendMessage(message, ...args);
    };
  });

  const url = new URL(`chrome-extension://${extensionId}/connect.html`);
  url.searchParams.set('mcpRelayUrl', 'ws://127.0.0.1:65534/relay');
  url.searchParams.set('client', JSON.stringify({ name: 'background-connect-test' }));
  url.searchParams.set('protocolVersion', '2');
  await connectPage.goto(url.toString());

  await expect.poll(() => connectPage.evaluate(() => typeof (window as Window & { resolveConnect?: unknown }).resolveConnect))
    .toBe('function');
  await expect.poll(() => extensionWorker.evaluate(async () => {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return activeTab?.url;
  })).toBe(originalUrl);

  await connectPage.evaluate(() => (window as Window & {
    resolveConnect?: (response: { success: boolean, error: string }) => void;
  }).resolveConnect?.({ success: false, error: 'Simulated relay failure' }));

  await expect(connectPage.getByText('Simulated relay failure')).toBeVisible();
  await expect.poll(() => extensionWorker.evaluate(async () => {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return activeTab?.url;
  })).toContain('/connect.html');
});

test('connect page removes legacy token and unknown query parameters', async ({ extensionPage, extensionId }) => {
  const url = new URL(`chrome-extension://${extensionId}/connect.html`);
  url.searchParams.set('mcpRelayUrl', 'ws://127.0.0.1:65534/unused');
  url.searchParams.set('client', JSON.stringify({ name: 'query-cleanup-test' }));
  url.searchParams.set('protocolVersion', '2');
  url.searchParams.set('token', 'legacy-secret');
  url.searchParams.set('unknown', 'discard-me');

  await extensionPage.goto(url.toString());

  await expect.poll(() => {
    const params = new URL(extensionPage.url()).searchParams;
    return {
      token: params.has('token'),
      unknown: params.has('unknown'),
      relay: params.has('mcpRelayUrl'),
      protocolVersion: params.get('protocolVersion'),
    };
  }).toEqual({
    token: false,
    unknown: false,
    relay: true,
    protocolVersion: '2',
  });
});
