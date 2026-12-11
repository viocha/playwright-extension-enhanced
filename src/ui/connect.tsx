/**
 * Copyright (c) Microsoft Corporation.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */


import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PageHeader } from './tabItem';
import * as icons from './icons';

import type { PageMessage, Selection, SessionOptions } from '../types';

type Status =
  | { type: 'connecting' | 'connected' | 'error', message: string }
  | { type: 'error', versionMismatch: { extensionVersion: string } };

// Version 2 clients send chrome.* commands. Version 3 clients send CDP.
const SUPPORTED_PROTOCOL_VERSIONS = [2, 3];
const params = new URLSearchParams(window.location.search);
const allowedParams = new Set(['mcpRelayUrl', 'client', 'protocolVersion', 'background', 'closeTabsOnDisconnect']);
for (const key of [...params.keys()]) {
  if (!allowedParams.has(key))
    params.delete(key);
}
const cleanUrl = new URL(window.location.href);
cleanUrl.search = params.toString();
if (cleanUrl.href !== window.location.href)
  window.history.replaceState(null, '', cleanUrl);
const options = sessionOptions();

function sessionOptions(): SessionOptions {
  let clientName = 'unknown';
  try {
    clientName = JSON.parse(params.get('client') || '{}').name || clientName;
  } catch {
  }
  const tabGroup = undefined;
  return {
    protocolVersion: requestedProtocolVersion(),
    clientName,
    tabGroup,
    background: params.get('background') === 'true',
    closeTabsOnDisconnect: params.get('closeTabsOnDisconnect') === 'true',
  };
}

function relayUrlError(relayUrl: string | null): string | undefined {
  if (!relayUrl)
    return 'Missing mcpRelayUrl parameter in URL.';
  try {
    const host = new URL(relayUrl).hostname;
    if (host !== '127.0.0.1' && host !== '[::1]')
      return `Playwright extension only allows loopback connections (127.0.0.1 or [::1]). Received host: ${host}`;
  } catch (e) {
    return `Invalid mcpRelayUrl parameter in URL: ${relayUrl}. ${e}`;
  }
}

function requestedProtocolVersion(): number {
  const version = parseInt(params.get('protocolVersion') ?? '', 10);
  return isNaN(version) ? 1 : version;
}

function protocolVersionError(): Status | undefined {
  if (options.protocolVersion > Math.max(...SUPPORTED_PROTOCOL_VERSIONS))
    return { type: 'error', versionMismatch: { extensionVersion: chrome.runtime.getManifest().version } };
  if (options.protocolVersion < Math.min(...SUPPORTED_PROTOCOL_VERSIONS))
    return { type: 'error', message: 'The client uses an unsupported protocol version. Update Playwright MCP or CLI to the latest version.' };
}

const ConnectApp: React.FC = () => {
  const [status, setStatus] = useState<Status | null>(null);

  const revealConnectPage = useCallback(async () => {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id === undefined)
      return;
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId !== undefined)
      await chrome.windows.update(tab.windowId, { focused: true });
  }, []);

  const showError = useCallback(async (message: string) => {
    setStatus({ type: 'error', message });
    await revealConnectPage().catch(() => {});
  }, [revealConnectPage]);

  const connect = useCallback(async (selection: Selection) => {
    const response = await chrome.runtime.sendMessage<PageMessage>({ type: 'connect', options, selection }).catch(e => ({ error: String(e) }));
    if (response?.success)
      setStatus({ type: 'connected', message: '"' + options.clientName + '" connected.' });
    else
      await showError(response?.error || '"' + options.clientName + '" failed to connect.');
  }, [showError]);

  useEffect(() => {
    const start = async () => {
      const relayUrl = params.get('mcpRelayUrl');
      const urlError = relayUrlError(relayUrl);
      if (urlError) {
        await showError(urlError);
        return;
      }
      const versionError = protocolVersionError();
      if (versionError) {
        setStatus(versionError);
        await revealConnectPage();
        return;
      }
      setStatus({ type: 'connecting', message: '"' + options.clientName + '" is connecting to Playwright Extension Enhanced.' });
      const response = await chrome.runtime.sendMessage<PageMessage>({ type: 'connectionRequested', mcpRelayUrl: relayUrl! }).catch(e => ({ error: String(e) }));
      if (!response?.success) {
        await showError(response?.error || 'Failed to initialize the connection.');
        return;
      }
      await connect({ allTabs: true });
    };
    void start();
    const keepalive = setInterval(() => void chrome.runtime.sendMessage<PageMessage>({ type: 'keepalive' }).catch(() => {}), 20_000);
    return () => clearInterval(keepalive);
  }, [connect, revealConnectPage, showError]);

  return (
    <div className='page'>
      <PageHeader />
      <div className='card'>
        {status && <StatusBanner status={status} />}
        {status?.type === 'connecting' && (
          <div className='card-body'>
            <div className='warning-banner'>
              {icons.alert()}
              <div>Connecting this local client grants it control over all debuggable tabs in every browser window.</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
const VersionMismatchError: React.FC<{ extensionVersion: string }> = ({ extensionVersion }) => {
  const readmeUrl = 'https://github.com/microsoft/playwright/blob/main/packages/extension/README.md';
  const chromeWebStoreUrl = 'https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm';
  return (
    <div>
      Playwright client trying to connect requires newer extension version (current version: {extensionVersion}).{' '}
      Update <a href={chromeWebStoreUrl} target='_blank' rel='noopener noreferrer'>Playwright Extension</a> from the Chrome Web Store to the latest version.{' '}
      See <a href={readmeUrl} target='_blank' rel='noopener noreferrer'>installation instructions</a> for more details.
    </div>
  );
};

const StatusBanner: React.FC<{ status: Status }> = ({ status }) => {
  return (
    <div className={`status-banner ${status.type}`}>
      {status.type === 'connected' && icons.check()}
      {status.type === 'error' && icons.cross()}
      {'versionMismatch' in status ? (
        <VersionMismatchError extensionVersion={status.versionMismatch.extensionVersion} />
      ) : (
        <div>{status.message}</div>
      )}
    </div>
  );
};

const container = document.getElementById('root');
if (container)
  createRoot(container).render(<ConnectApp />);
