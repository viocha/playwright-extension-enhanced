import { createHash } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const target = Bun.argv[2] ?? 'chrome-mv3';
const outputDir = resolve('dist', target);
const manifestPath = join(outputDir, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
  version: string;
  key: string;
  manifest_version: number;
  permissions: string[];
  host_permissions: string[];
  background: { service_worker: string; type: string };
};

const expectedExtensionId = 'mmlmfjhmonkocbjadbfplnigmagldckm';
const digest = createHash('sha256')
  .update(Buffer.from(manifest.key, 'base64'))
  .digest()
  .subarray(0, 16);
const extensionId = [...digest]
  .map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15)))
  .join('');

if (extensionId !== expectedExtensionId)
  throw new Error(`Extension ID changed: expected ${expectedExtensionId}, received ${extensionId}`);
if (manifest.version !== '0.7.0.1')
  throw new Error(`Unexpected extension version: ${manifest.version}`);
if (manifest.manifest_version !== 3)
  throw new Error(`Expected Manifest V3, received ${manifest.manifest_version}`);
if (manifest.background.type !== 'module')
  throw new Error('Background service worker must use module type');
if (!manifest.permissions.includes('debugger') || !manifest.permissions.includes('tabs'))
  throw new Error('Required debugger/tabs permissions are missing');
if (!manifest.host_permissions.includes('<all_urls>'))
  throw new Error('Required host permission <all_urls> is missing');

await access(join(outputDir, manifest.background.service_worker));
await access(join(outputDir, 'connect.html'));
await access(join(outputDir, 'manage.html'));

console.log(JSON.stringify({
  target,
  outputDir,
  extensionId,
  manifestVersion: manifest.manifest_version,
  version: manifest.version,
  permissions: manifest.permissions.length,
  verified: true,
}, null, 2));
