import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

export function extensionEndpointForProfile(profileDir: string): string {
  const endpoint = new URL('extension://chromium/Default');
  endpoint.searchParams.set('userDataDir', profileDir);
  endpoint.searchParams.set('executablePath', chromium.executablePath());
  return endpoint.toString();
}

export async function closeHeadlessBrowser(profileDir: string): Promise<void> {
  try {
    const activePort = await readFile(join(profileDir, 'DevToolsActivePort'), 'utf8');
    const port = Number(activePort.split(/\r?\n/)[0]);
    if (!Number.isInteger(port) || port <= 0)
      return;

    const versionResponse = await fetch('http://127.0.0.1:' + port + '/json/version');
    if (!versionResponse.ok)
      return;

    const version = await versionResponse.json() as { webSocketDebuggerUrl?: string };
    if (!version.webSocketDebuggerUrl)
      return;

    const socket = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('Could not connect to headless Chromium DevTools')), { once: true });
    });

    const closed = new Promise<void>(resolve => {
      const timeout = setTimeout(() => {
        socket.close();
        resolve();
      }, 3_000);
      socket.addEventListener('close', () => {
        clearTimeout(timeout);
        resolve();
      }, { once: true });
    });

    socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    await closed;
  } catch {
    // Chromium may already have exited during cleanup.
  }
}
