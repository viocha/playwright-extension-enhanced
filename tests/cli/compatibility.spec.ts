import { test, expect, extensionBuildPath } from '../fixtures/extension';
import { closeHeadlessBrowser, extensionEndpointForProfile } from '../helpers/extension-relay';
import { runPlaywrightCli } from '../helpers/playwright-cli';

const sessionName = 'playwright-extension-cli-smoke';

test('@cli Playwright CLI attaches and executes a page operation through the extension Relay', async ({ extensionProfileDir }) => {
  test.setTimeout(90_000);

  let attached = false;
  try {
    const attachOutput = await runPlaywrightCli([
      '-s=' + sessionName,
      'attach',
      '--cdp=' + extensionEndpointForProfile(extensionProfileDir),
      '--no-tab-group',
    ], extensionBuildPath());
    attached = true;
    expect(attachOutput).toContain('attached to `chromium`');

    const code = `async page => {
      await page.setContent("<title>cli-relay-smoke</title>");
      const cdp = await page.context().newCDPSession(page);
      try {
        const evaluated = await cdp.send('Runtime.evaluate', {
          expression: 'document.title',
          returnByValue: true,
        });
        const tabs = await cdp.send('BrowserExtension.call', {
          method: 'tabs.query',
          args: [{}],
        });
        return {
          title: await page.title(),
          cdpTitle: evaluated.result.value,
          tabCount: tabs.length,
        };
      } finally {
        await cdp.detach();
      }
    }`;
    const output = await runPlaywrightCli([
      '-s=' + sessionName,
      '--json',
      '--raw',
      'run-code',
      code,
    ], extensionBuildPath());

    const response = JSON.parse(output) as { result: string };
    const result = JSON.parse(response.result) as { title: string, cdpTitle: string, tabCount: number };
    expect(result).toMatchObject({ title: 'cli-relay-smoke', cdpTitle: 'cli-relay-smoke' });
    expect(result.tabCount).toBeGreaterThan(0);
  } finally {
    if (attached) {
      await runPlaywrightCli(['-s=' + sessionName, 'detach'], extensionBuildPath(), 15_000).catch(() => {});
    }
    await closeHeadlessBrowser(extensionProfileDir);
  }
});
