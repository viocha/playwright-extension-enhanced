import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect, test as base } from '@playwright/test';

import type { BrowserContext, Page, Worker } from '@playwright/test';

type ExtensionFixtures = {
  extensionProfileDir: string;
  extensionContext: BrowserContext;
  extensionWorker: Worker;
  extensionId: string;
  extensionPage: Page;
};

export function extensionBuildPath(): string {
  return resolve(process.env.PW_EXTENSION_PATH ?? join('dist', 'chrome-mv3'));
}

async function removeProfile(profileDir: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await rm(profileDir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '') || attempt === 9)
        throw error;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
}

export const test = base.extend<ExtensionFixtures>({
  extensionProfileDir: async ({}, use) => {
    const profileDir = await mkdtemp(join(tmpdir(), 'playwright-extension-test-'));
    try {
      await use(profileDir);
    } finally {
      await removeProfile(profileDir);
    }
  },

  extensionContext: async ({ extensionProfileDir }, use) => {
    const extensionPath = extensionBuildPath();
    await access(join(extensionPath, 'manifest.json')).catch(() => {
      throw new Error(`Extension build not found at ${extensionPath}. Run the WXT build first.`);
    });

    const context = await chromium.launchPersistentContext(extensionProfileDir, {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        '--no-first-run',
        '--no-default-browser-check',
      ],
      timeout: 30_000,
    });

    try {
      await use(context);
    } finally {
      await context.close();
    }
  },

  extensionWorker: async ({ extensionContext }, use) => {
    const isExtensionWorker = (worker: Worker) => worker.url().startsWith('chrome-extension://');
    const worker = extensionContext.serviceWorkers().find(isExtensionWorker)
      ?? await extensionContext.waitForEvent('serviceworker', { predicate: isExtensionWorker, timeout: 15_000 });
    await use(worker);
  },

  extensionId: async ({ extensionWorker }, use) => {
    await use(new URL(extensionWorker.url()).host);
  },

  extensionPage: async ({ extensionContext }, use) => {
    const page = await extensionContext.newPage();
    await use(page);
  },
});

export { expect };
