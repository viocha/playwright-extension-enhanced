import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const cliPath = resolve('node_modules/@playwright/cli/playwright-cli.js');
const headlessPreloadPath = resolve('tests/fixtures/headless-chrome-preload.cjs');

export function runPlaywrightCli(args: string[], extensionPath: string, timeoutMs = 45_000): Promise<string> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: '1',
    NO_UPDATE_NOTIFIER: '1',
    PWTEST_EXTENSION_PATH: extensionPath,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--require="' + headlessPreloadPath.replaceAll('\\', '/') + '"'].filter(Boolean).join(' '),
  };
  delete env.PLAYWRIGHT_MCP_EXTENSION_TOKEN;

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd: process.cwd(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timeout);
      callback();
    };
    const timeout = setTimeout(() => {
      finish(() => {
        child.kill();
        rejectPromise(new Error('playwright-cli timed out: ' + args.join(' ')));
      });
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => stdout += chunk);
    child.stderr.on('data', chunk => stderr += chunk);
    child.once('error', error => finish(() => rejectPromise(error)));
    child.once('close', exitCode => finish(() => {
      if (exitCode === 0)
        resolvePromise(stdout.trim());
      else
        rejectPromise(new Error('playwright-cli exited with ' + exitCode + '\\nstdout:\\n' + stdout + '\\nstderr:\\n' + stderr));
    }));
  });
}
