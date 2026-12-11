'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const originalSpawn = childProcess.spawn;

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function openConnectPage(child, userDataDir, connectUrl) {
  const deadline = Date.now() + 15_000;
  let port;

  while (Date.now() < deadline) {
    try {
      const contents = fs.readFileSync(path.join(userDataDir, 'DevToolsActivePort'), 'utf8');
      port = Number(contents.split(/\r?\n/)[0]);
      if (Number.isInteger(port) && port > 0)
        break;
    } catch {
    }

    await sleep(100);
  }

  if (!port)
    throw new Error('Timed out waiting for the headless Chromium DevTools endpoint');

  const endpoint = 'http://127.0.0.1:' + port;
  let ready = false;

  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch(endpoint + '/json/version');
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
    }

    await sleep(100);
  }

  if (!ready)
    throw new Error('Headless Chromium DevTools endpoint did not become ready');

  const response = await fetch(endpoint + '/json/new?' + encodeURIComponent(connectUrl), {
    method: 'PUT',
  });

  if (!response.ok)
    throw new Error('Failed to open the extension connect page: HTTP ' + response.status);
}

childProcess.spawn = function (command, args, options) {
  const connectPageIndex = Array.isArray(args)
    ? args.findIndex(arg => typeof arg === 'string' && arg.startsWith('chrome-extension://') && arg.includes('/connect.html?'))
    : -1;

  if (connectPageIndex === -1)
    return originalSpawn.call(this, command, args, options);

  const extensionPath = process.env.PWTEST_EXTENSION_PATH;
  if (!extensionPath)
    throw new Error('PWTEST_EXTENSION_PATH is required for headless extension tests');

  const userDataArg = args.find(arg => typeof arg === 'string' && arg.startsWith('--user-data-dir='));
  if (!userDataArg)
    throw new Error('Playwright did not provide a user data directory for the extension profile');

  const userDataDir = userDataArg.slice('--user-data-dir='.length);
  const connectUrl = args[connectPageIndex];
  const headlessArgs = [
    '--headless=new',
    '--load-extension=' + extensionPath,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
  ];
  const browserArgs = args.map((arg, index) => index === connectPageIndex ? 'about:blank' : arg);
  const child = originalSpawn.call(this, command, [...headlessArgs, ...browserArgs], options);

  void openConnectPage(child, userDataDir, connectUrl).catch(error => {
    child.emit('error', new Error('Failed to open the extension connect page in headless Chromium: ' + error.message));
    child.kill();
  });

  return child;
};
