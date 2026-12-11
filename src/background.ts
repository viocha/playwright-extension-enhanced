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


import { ChromeListeners } from './chromeListeners';
import { ConnectionBroker } from './connectionBroker';
import { TabGroupManager } from './tabGroupManager';
import { TabPicker } from './tabPicker';
import { TabRegistry } from './tabRegistry';

import type { PageMessage } from './types';

class Extension {
  private _broker: ConnectionBroker;
  private _picker: TabPicker;
  private _ready: Promise<unknown>;
  private _recentActiveTabs = new Map<number, number[]>();
  private _connectTabs = new Set<number>();
  private _activeTabsReady: Promise<void>;

  constructor() {
    const listeners = new ChromeListeners();
    const registry = new TabRegistry(listeners);
    const groups = new TabGroupManager(registry, listeners);
    this._ready = Promise.all([registry.ready, groups.ready]);
    this._picker = new TabPicker(registry, groups);
    this._broker = new ConnectionBroker(registry, groups, this._picker, listeners);
    this._activeTabsReady = this._loadRecentActiveTabs();
    chrome.tabs.onActivated.addListener(({ tabId, windowId }) => void this._rememberActiveTab(tabId, windowId));
    chrome.tabs.onCreated.addListener(tab => void this._handleConnectTab(tab));
    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (changeInfo.url)
        void this._handleConnectTab(tab);
    });
    chrome.tabs.onRemoved.addListener(tabId => this._connectTabs.delete(tabId));
    void chrome.tabs.query({ active: true }).then(tabs => Promise.all(
      tabs.filter(tab => tab.id !== undefined && tab.windowId !== undefined)
        .map(tab => this._rememberActiveTab(tab.id!, tab.windowId!)),
    ));
    chrome.runtime.onMessage.addListener(this._onMessage.bind(this));
    chrome.action.onClicked.addListener(() => void this._showManagePage());
  }

  private _isConnectPage(url?: string): boolean {
    if (!url)
      return false;
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'chrome-extension:'
        && parsed.hostname === chrome.runtime.id
        && parsed.pathname === '/connect.html';
    } catch {
      return false;
    }
  }

  private async _loadRecentActiveTabs(): Promise<void> {
    const stored = await chrome.storage.session.get('recentActiveTabs').catch((): { recentActiveTabs?: unknown } => ({}));
    const entries = stored.recentActiveTabs as Record<string, number[]> | undefined;
    for (const [windowId, tabIds] of Object.entries(entries ?? {})) {
      const id = Number(windowId);
      if (Number.isInteger(id) && Array.isArray(tabIds))
        this._recentActiveTabs.set(id, tabIds.filter(tabId => Number.isInteger(tabId)).slice(0, 5));
    }
  }

  private async _rememberActiveTab(tabId: number, windowId: number): Promise<void> {
    await this._activeTabsReady;
    if (this._connectTabs.has(tabId))
      return;
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab || this._isConnectPage(tab.url))
      return;
    const recent = this._recentActiveTabs.get(windowId) ?? [];
    this._recentActiveTabs.set(windowId, [tabId, ...recent.filter(id => id !== tabId)].slice(0, 5));
    await chrome.storage.session.set({
      recentActiveTabs: Object.fromEntries(this._recentActiveTabs),
    }).catch(() => {});
  }

  private async _handleConnectTab(tab: chrome.tabs.Tab): Promise<void> {
    if (tab.id === undefined || tab.windowId === undefined || !this._isConnectPage(tab.url))
      return;
    const tabId = tab.id;
    const windowId = tab.windowId;
    if (this._connectTabs.has(tabId))
      return;
    this._connectTabs.add(tabId);
    await this._activeTabsReady;

    const recent = this._recentActiveTabs.get(windowId) ?? [];
    let previousTabId: number | undefined;
    for (const candidateId of recent) {
      if (candidateId === tabId)
        continue;
      const candidate = await chrome.tabs.get(candidateId).catch(() => undefined);
      if (candidate && candidate.windowId === windowId) {
        previousTabId = candidateId;
        break;
      }
    }

    if (previousTabId === undefined) {
      const tabs = await chrome.tabs.query({ windowId });
      const previous = tabs
        .filter(candidate => candidate.id !== tabId)
        .sort((a, b) => Math.abs((tab.index ?? 0) - a.index) - Math.abs((tab.index ?? 0) - b.index))[0];
      previousTabId = previous?.id;
    }

    if (previousTabId !== undefined)
      await chrome.tabs.update(previousTabId, { active: true }).catch(() => {});
  }

  private async _showManagePage(): Promise<void> {
    const url = chrome.runtime.getURL('manage.html');
    const [tab] = await chrome.tabs.query({ url });
    if (!tab) {
      await chrome.tabs.create({ url });
      return;
    }
    await chrome.tabs.update(tab.id!, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }

  // Chrome does not support promise-based message handlers: https://issues.chromium.org/issues/40753031
  private _onMessage(message: PageMessage, sender: chrome.runtime.MessageSender, sendResponse: (response: object) => void): boolean {
    this._handleMessage(message, sender.tab?.id).then(
        result => sendResponse({ success: true, ...result }),
        error => sendResponse({ success: false, error: error.message }));
    return true;
  }

  private async _handleMessage(message: PageMessage, senderTabId: number | undefined): Promise<object | void> {
    await this._ready;
    switch (message.type) {
      case 'connectionRequested':
        return await this._broker.request(senderTabId!, message.mcpRelayUrl);
      case 'getCandidates':
        return await this._picker.candidates();
      case 'connect':
        return await this._broker.connect(senderTabId!, message.options, message.selection);
      case 'getStatus':
        return { sessions: this._broker.status() };
      case 'disconnect':
        return this._broker.disconnect(message.sessionId);
      case 'keepalive':
        // The message itself resets the idle timer of the service worker.
        return;
    }
  }
}

export function startExtension(): void {
  new Extension();
}
