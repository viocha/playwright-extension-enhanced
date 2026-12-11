import { createHash } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';

const EXPECTED_EXTENSION_ID = 'mmlmfjhmonkocbjadbfplnigmagldckm';
const EXPECTED_PERMISSIONS = [
  'activeTab',
  'alarms',
  'bookmarks',
  'browsingData',
  'clipboardRead',
  'clipboardWrite',
  'contentSettings',
  'contextMenus',
  'cookies',
  'debugger',
  'declarativeNetRequest',
  'declarativeNetRequestFeedback',
  'desktopCapture',
  'downloads',
  'downloads.open',
  'favicon',
  'fontSettings',
  'history',
  'identity',
  'idle',
  'management',
  'nativeMessaging',
  'notifications',
  'offscreen',
  'pageCapture',
  'power',
  'privacy',
  'proxy',
  'scripting',
  'sessions',
  'sidePanel',
  'storage',
  'tabCapture',
  'tabGroups',
  'tabs',
  'topSites',
  'unlimitedStorage',
  'webNavigation',
  'webRequest',
];

test('build output preserves extension identity, permissions and entrypoints', async () => {
  const extensionPath = join(process.cwd(), 'dist', 'chrome-mv3');
  const manifest = JSON.parse(await readFile(join(extensionPath, 'manifest.json'), 'utf8')) as {
    version: string;
    key: string;
    manifest_version: number;
    permissions: string[];
    host_permissions: string[];
    background: { service_worker: string; type: string };
    icons: Record<string, string>;
    action: { default_icon: Record<string, string> };
  };

  const digest = createHash('sha256')
    .update(Buffer.from(manifest.key, 'base64'))
    .digest()
    .subarray(0, 16);
  const extensionId = [...digest]
    .map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15)))
    .join('');

  expect(extensionId).toBe(EXPECTED_EXTENSION_ID);
  expect(manifest.version).toBe('0.7.0.1');
  expect(manifest.manifest_version).toBe(3);
  expect(new Set(manifest.permissions)).toEqual(new Set(EXPECTED_PERMISSIONS));
  expect(manifest.host_permissions).toContain('<all_urls>');
  expect(manifest.background.type).toBe('module');

  await access(join(extensionPath, manifest.background.service_worker));
  await access(join(extensionPath, 'connect.html'));
  await access(join(extensionPath, 'manage.html'));

  for (const icon of new Set([
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
  ])) {
    await access(join(extensionPath, icon));
  }
});
