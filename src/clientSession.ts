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


import { checkCdpMethod } from './cdpPolicy';

import type { ClientChannel } from './channel';
import type { OwnedTab } from './ownedTab';
import type { TabRegistry } from './tabRegistry';
import type { SessionOptions } from './types';

function resolveExtensionApiMethod(method: unknown): { owner: any, fn: (...args: any[]) => any } {
  if (typeof method !== 'string' || method.length > 256)
    throw new Error('Invalid extension API method');
  const parts = method.split('.');
  if (parts.length < 2 || parts.length > 6 || parts.some(part => !/^[A-Za-z][A-Za-z0-9_]*$/.test(part) || ['__proto__', 'prototype', 'constructor'].includes(part)))
    throw new Error('Invalid extension API method path');
  let owner: any = chrome;
  for (const part of parts.slice(0, -1)) {
    owner = owner?.[part];
    if (owner === undefined || owner === null)
      throw new Error('Unknown extension API namespace: ' + part);
  }
  const fn = owner[parts[parts.length - 1]!];
  if (typeof fn !== 'function')
    throw new Error('Unknown extension API method: ' + method);
  return { owner, fn };
}

async function callExtensionApi(method: unknown, args: unknown[] = [], callback = false): Promise<unknown> {
  if (!Array.isArray(args))
    throw new Error('Extension API args must be an array');
  const { owner, fn } = resolveExtensionApiMethod(method);
  if (callback) {
    return await new Promise((resolve, reject) => {
      fn.apply(owner, [...args, (...values: any[]) => {
        const lastError = chrome.runtime.lastError;
        if (lastError)
          reject(new Error(lastError.message));
        else
          resolve(values.length > 1 ? values : values[0]);
      }]);
    });
  }
  return await fn.apply(owner, args);
}
type CDPCommand = {
  id: number;
  method: string;
  params?: any;
  sessionId?: string;
};

type Target = {
  tab: OwnedTab;
  sessionId: string;
  targetInfo: { targetId: string, [key: string]: any };
  // Sessions of the workers and the frames of the tab. Chrome gives their ids.
  childSessionIds: Set<string>;
  domainSubscriptions: Map<string, Set<string>>;
  pendingDomainEnables: Map<string, Set<string>>;
};

// One connected client. The client sends CDP commands and gets CDP events, as if it is connected to a browser
// that has only the tabs of this client. Each attached tab is a target with a session.
// This class is the only one that sends the commands of a client to Chrome, for all protocol versions.
export class ClientSession {
  readonly options: SessionOptions;
  private _channel: ClientChannel;
  private _registry: TabRegistry;
  private _attachableTabIds = new Set<number>();
  private _targets = new Map<number, Target>();
  private _syntheticBrowserSessions = new Map<string, { target: Target, parentSessionId: string, browserTargetId: string }>();
  private _syntheticSessions = new Map<string, { target: Target, parentSessionId: string, targetId: string }>();
  private _autoAttach = false;
  private _lastSessionId = 0;
  private _didInitialize!: () => void;
  // The client gets no response before its first tabs are known.
  private _initialized = new Promise<void>(resolve => this._didInitialize = resolve);

  // True when the tabs of the session close with it.
  closesTabs = false;

  onClose?: () => void;

  constructor(channel: ClientChannel, registry: TabRegistry, options: SessionOptions) {
    this.options = options;
    this._channel = channel;
    this._registry = registry;
    this._channel.onMessage = message => void this._handleMessage(message);
    this._channel.onClose = () => this.onClose?.();
  }

  close(reason: string): void {
    this._channel.close(reason);
  }

  didInitialize(): void {
    this._didInitialize();
  }

  tabClaimed(tab: chrome.tabs.Tab): void {
    this._attachableTabIds.add(tab.id!);
    if (this._autoAttach)
      void this._attach(tab.id!).catch(() => {});
  }

  // The client lost the tab, the tab closed, or Chrome detached the debugger.
  tabDetached(tabId: number): void {
    this._attachableTabIds.delete(tabId);
    const target = this._targets.get(tabId);
    if (!target)
      return;
    this._targets.delete(tabId);
    for (const [sessionId, synthetic] of this._syntheticSessions) {
      if (synthetic.target !== target)
        continue;
      this._syntheticSessions.delete(sessionId);
      synthetic.target.childSessionIds.delete(sessionId);
      synthetic.target.domainSubscriptions.delete(sessionId);
      for (const pending of synthetic.target.pendingDomainEnables.values())
        pending.delete(sessionId);
      this._channel.send({ method: 'Target.detachedFromTarget', sessionId: synthetic.parentSessionId, params: { sessionId, targetId: synthetic.targetId } });
    }
    for (const [sessionId, synthetic] of this._syntheticBrowserSessions) {
      if (synthetic.target !== target)
        continue;
      this._syntheticBrowserSessions.delete(sessionId);
      target.domainSubscriptions.delete(sessionId);
      for (const pending of target.pendingDomainEnables.values())
        pending.delete(sessionId);
      this._channel.send({
        method: 'Target.detachedFromTarget',
        ...(synthetic.parentSessionId ? { sessionId: synthetic.parentSessionId } : {}),
        params: { sessionId, targetId: synthetic.browserTargetId },
      });
    }
    this._channel.send({
      method: 'Target.detachedFromTarget',
      params: { sessionId: target.sessionId, targetId: target.targetInfo.targetId },
    });
  }

  cdpEvent(source: chrome.debugger.DebuggerSession, method: string, params?: any): void {
    const target = this._targets.get(source.tabId!);
    if (!target)
      return;
    if (method === 'Target.attachedToTarget')
      target.childSessionIds.add(params.sessionId);
    else if (method === 'Target.detachedFromTarget')
      target.childSessionIds.delete(params.sessionId);

    if (source.sessionId) {
      this._channel.send({ sessionId: source.sessionId, method, params });
      return;
    }

    const domain = method.split('.')[0]!;
    if (domain === 'Target' || domain === 'Inspector') {
      this._channel.send({ sessionId: target.sessionId, method, params });
      for (const [sessionId, syntheticBrowser] of this._syntheticBrowserSessions) {
        if (syntheticBrowser.target === target)
          this._channel.send({ sessionId, method, params });
      }
      for (const [sessionId, synthetic] of this._syntheticSessions) {
        if (synthetic.target === target)
          this._channel.send({ sessionId, method, params });
      }
      return;
    }

    const pending = target.pendingDomainEnables.get(domain);
    if (pending?.size) {
      for (const sessionId of pending)
        this._channel.send({ sessionId, method, params });
      return;
    }

    if (target.domainSubscriptions.get(target.sessionId)?.has(domain))
      this._channel.send({ sessionId: target.sessionId, method, params });
    for (const [sessionId, syntheticBrowser] of this._syntheticBrowserSessions) {
      if (syntheticBrowser.target === target && target.domainSubscriptions.get(sessionId)?.has(domain))
        this._channel.send({ sessionId, method, params });
    }
    for (const [sessionId, synthetic] of this._syntheticSessions) {
      if (synthetic.target === target && target.domainSubscriptions.get(sessionId)?.has(domain))
        this._channel.send({ sessionId, method, params });
    }
  }

  private async _handleMessage({ id, method, params, sessionId }: CDPCommand): Promise<void> {
    try {
      await this._initialized;
      const result = await this._handleCommand(method, params, sessionId);
      this._channel.send({ id, sessionId, result: result ?? {} });
    } catch (error: any) {
      this._channel.send({ id, sessionId, error: cdpError(error) });
    }
  }

  private async _handleCommand(method: string, params: any, sessionId: string | undefined): Promise<unknown> {
    switch (method) {
      case 'BrowserExtension.call':
        return await callExtensionApi(params?.method, params?.args, params?.callback === true);
      case 'Target.attachToBrowserTarget': {
        const parentTarget = this._targetForSession(method, sessionId);
        const parentSessionId = sessionId ?? '';
        const browserSessionId = 'pw-browser-' + (++this._lastSessionId);
        const browserTargetId = 'pw-browser-target-' + this._lastSessionId;
        this._syntheticBrowserSessions.set(browserSessionId, { target: parentTarget, parentSessionId, browserTargetId });
        parentTarget.domainSubscriptions.set(browserSessionId, new Set());
        // Target.attachToBrowserTarget returns the synthetic session id directly.
        // Emitting Target.attachedToTarget here would make Playwright interpret
        // the bridge as an iframe belonging to the first page target.
        return { sessionId: browserSessionId };
      }
      case 'Target.attachToTarget': {
        if (sessionId && this._syntheticBrowserSessions.has(sessionId))
          return this._attachSyntheticTarget(params?.targetId, sessionId);

        // BrowserContext.newCDPSession(page) reaches the extension as a
        // root-level Target.attachToTarget command routed through the page
        // debugger session. Attaching the page to itself is invalid, so
        // emulate a child session and route it back to the same owned tab.
        const target = this._findTarget(candidate => candidate.targetInfo.targetId === params?.targetId);
        if (target && (!sessionId || target.sessionId === sessionId))
          return this._attachSyntheticTarget(params?.targetId, target.sessionId);
        break;
      }
      case 'Target.detachFromTarget': {
        if (sessionId && this._syntheticBrowserSessions.has(sessionId))
          return this._detachSyntheticTarget(params?.sessionId, sessionId);
        if (sessionId && this._syntheticSessions.get(params?.sessionId)?.parentSessionId === sessionId)
          return this._detachSyntheticTarget(params?.sessionId, sessionId);
        if (sessionId && this._syntheticBrowserSessions.get(params?.sessionId)?.parentSessionId === sessionId)
          return this._detachSyntheticBrowserSession(params.sessionId);
        if (!sessionId && this._syntheticBrowserSessions.has(params?.sessionId))
          return this._detachSyntheticBrowserSession(params.sessionId);
        break;
      }
      case 'Browser.getVersion':
        return { protocolVersion: '1.3', product: 'Chrome/Extension-Bridge', userAgent: 'CDP-Bridge-Server/1.0.0' };
      case 'Browser.setDownloadBehavior':
        return {};
      case 'Target.setAutoAttach':
        if (sessionId)
          break;
        this._autoAttach = true;
        await Promise.all([...this._attachableTabIds].map(tabId => this._attach(tabId).catch(() => {})));
        return {};
      case 'Target.getTargetInfo':
        // Playwright sends this command after Target.setAutoAttach, when the client can have no attached tab.
        if (sessionId)
          break;
        return {};
      case 'Target.createTarget':
        return await this._createTarget(params?.url, params?.background);
      case 'Target.closeTarget':
        return await this._closeTarget(params?.targetId);
      case 'Page.bringToFront':
      case 'Target.activateTarget':
        if (this.options.background)
          return {};
        break;
    }
    const syntheticBrowser = sessionId ? this._syntheticBrowserSessions.get(sessionId) : undefined;
    const toggle = /^([A-Za-z][A-Za-z0-9_]*)\.(enable|disable)$/.exec(method);
    if (toggle) {
      const synthetic = sessionId ? this._syntheticSessions.get(sessionId) : undefined;
      const target = syntheticBrowser?.target ?? synthetic?.target ?? this._targetForSession(method, sessionId);
      if (!sessionId || syntheticBrowser || synthetic || sessionId === target.sessionId)
        return await this._handleDomainToggle(target, sessionId ?? target.sessionId, method, params, toggle[1]!, toggle[2]!);
    }
    if (syntheticBrowser)
      return await syntheticBrowser.target.tab.sendCommand(undefined, method, params);
    const synthetic = sessionId ? this._syntheticSessions.get(sessionId) : undefined;
    if (synthetic)
      return await synthetic.target.tab.sendCommand(undefined, method, params);
    checkCdpMethod(method);
    const target = this._targetForSession(method, sessionId);
    return await target.tab.sendCommand(target.sessionId === sessionId ? undefined : sessionId, method, params);
  }

  private _attachSyntheticTarget(targetId: string | undefined, parentSessionId: string): { sessionId: string } {
    const browserSession = this._syntheticBrowserSessions.get(parentSessionId);
    const parentTarget = browserSession?.target ?? this._findTarget(candidate => candidate.sessionId === parentSessionId);
    if (!parentTarget)
      throw new Error('Unknown CDP parent session: ' + parentSessionId);
    const target = this._findTarget(candidate => candidate.targetInfo.targetId === targetId);
    if (!target)
      throw new Error('No attached tab for targetId: ' + targetId);
    if (!browserSession && target !== parentTarget)
      throw new Error('A page CDP session can only attach to its own target');
    const sessionId = 'pw-cdp-' + (++this._lastSessionId);
    const syntheticTargetId = 'pw-cdp-target-' + sessionId;
    this._syntheticSessions.set(sessionId, { target, parentSessionId, targetId: syntheticTargetId });
    target.childSessionIds.add(sessionId);
    target.domainSubscriptions.set(sessionId, new Set());
    // Target.attachToTarget returns the synthetic session id directly. Do not
    // emit Target.attachedToTarget: this is a virtual session for the same tab,
    // not a nested target that should be discovered as an iframe or worker.
    return { sessionId };
  }

  private async _detachSyntheticTarget(sessionId: string | undefined, parentSessionId: string): Promise<object> {
    const synthetic = sessionId ? this._syntheticSessions.get(sessionId) : undefined;
    if (synthetic?.parentSessionId === parentSessionId) {
      this._syntheticSessions.delete(sessionId!);
      synthetic.target.childSessionIds.delete(sessionId!);
      await this._releaseDomainSubscriptions(synthetic.target, sessionId!);
      this._channel.send({ method: 'Target.detachedFromTarget', sessionId: parentSessionId, params: { sessionId, targetId: synthetic.targetId } });
    }
    return {};
  }

  private async _detachSyntheticBrowserSession(browserSessionId: string): Promise<object> {
    const browserSession = this._syntheticBrowserSessions.get(browserSessionId);
    if (!browserSession)
      return {};
    for (const [sessionId, synthetic] of this._syntheticSessions) {
      if (synthetic.parentSessionId !== browserSessionId)
        continue;
      this._syntheticSessions.delete(sessionId);
      synthetic.target.childSessionIds.delete(sessionId);
      await this._releaseDomainSubscriptions(synthetic.target, sessionId);
      this._channel.send({ method: 'Target.detachedFromTarget', sessionId: browserSessionId, params: { sessionId, targetId: synthetic.targetId } });
    }
    this._syntheticBrowserSessions.delete(browserSessionId);
    await this._releaseDomainSubscriptions(browserSession.target, browserSessionId);
    this._channel.send({
      method: 'Target.detachedFromTarget',
      ...(browserSession.parentSessionId ? { sessionId: browserSession.parentSessionId } : {}),
      params: { sessionId: browserSessionId, targetId: browserSession.browserTargetId },
    });
    return {};
  }

  private async _createTarget(url: string | undefined, background: boolean | undefined): Promise<{ targetId: string }> {
    const tab = await chrome.tabs.create({ url, active: !this.options.background && !background });
    if (this._channel.closed)
      throw new Error('Client disconnected');
    // The response announces the tab to the client.
    this._registry.claim(tab, this, { announce: false });
    this._attachableTabIds.add(tab.id!);
    const target = await this._attach(tab.id!);
    return { targetId: target.targetInfo.targetId };
  }

  private async _closeTarget(targetId: string | undefined): Promise<{ success: boolean }> {
    const target = this._findTarget(target => target.targetInfo.targetId === targetId);
    if (!target)
      return { success: false };
    await chrome.tabs.remove(target.tab.tabId);
    return { success: true };
  }

  // A command with no session is for the browser. Chrome needs a tab for each command, and the result does not depend on the tab.
  private _targetForSession(method: string, sessionId: string | undefined): Target {
    if (!sessionId) {
      const [target] = this._targets.values();
      if (!target)
        throw new Error(`No attached tab to forward browser-level command: ${method}`);
      return target;
    }
    const target = this._findTarget(target => target.sessionId === sessionId || target.childSessionIds.has(sessionId));
    if (!target)
      throw new Error(`No tab found for sessionId: ${sessionId}`);
    return target;
  }

  private async _attach(tabId: number): Promise<Target> {
    const existing = this._targets.get(tabId);
    if (existing)
      return existing;
    const tab = this._registry.ownedTab(tabId);
    if (tab?.session !== this)
      throw new Error(`Tab ${tabId} is not owned by this client`);
    await tab.attach('1.3');
    const { targetInfo } = await tab.sendCommand(undefined, 'Target.getTargetInfo') as { targetInfo: { targetId: string } };
    // The client can lose the tab during the attach. It then gets no target, because no detach event follows.
    if (this._registry.ownedTab(tabId) !== tab)
      throw new Error(`Tab ${tabId} is not owned by this client`);
    const sessionId = 'pw-tab-' + (++this._lastSessionId);
    const target: Target = { tab, sessionId, targetInfo, childSessionIds: new Set(), domainSubscriptions: new Map([[sessionId, new Set()]]), pendingDomainEnables: new Map() };
    this._targets.set(tabId, target);
    this._channel.send({
      method: 'Target.attachedToTarget',
      // `tabId` is not in CDP. It is the id of the tab in the chrome.tabs API.
      params: { sessionId: target.sessionId, targetInfo: { ...targetInfo, attached: true, tabId }, waitingForDebugger: false },
    });
    return target;
  }

  private async _handleDomainToggle(target: Target, sessionId: string, method: string, params: any, domain: string, action: string): Promise<unknown> {
    let enabled = target.domainSubscriptions.get(sessionId);
    if (!enabled) {
      enabled = new Set();
      target.domainSubscriptions.set(sessionId, enabled);
    }
    if (action === 'enable') {
      if (enabled.has(domain))
        return {};
      enabled.add(domain);
      let pending = target.pendingDomainEnables.get(domain);
      if (!pending) {
        pending = new Set();
        target.pendingDomainEnables.set(domain, pending);
      }
      pending.add(sessionId);
      try {
        return await target.tab.sendCommand(undefined, method, params);
      } catch (error) {
        enabled.delete(domain);
        throw error;
      } finally {
        pending.delete(sessionId);
        if (!pending.size)
          target.pendingDomainEnables.delete(domain);
      }
    }
    if (!enabled.delete(domain))
      return {};
    if (this._domainEnableCount(target, domain) > 0)
      return {};
    return await target.tab.sendCommand(undefined, method, params);
  }

  private _domainEnableCount(target: Target, domain: string): number {
    let count = 0;
    for (const domains of target.domainSubscriptions.values()) {
      if (domains.has(domain))
        count++;
    }
    return count;
  }

  private async _releaseDomainSubscriptions(target: Target, sessionId: string): Promise<void> {
    const enabled = target.domainSubscriptions.get(sessionId);
    target.domainSubscriptions.delete(sessionId);
    for (const pending of target.pendingDomainEnables.values())
      pending.delete(sessionId);
    if (!enabled)
      return;
    for (const domain of enabled) {
      if (this._domainEnableCount(target, domain) === 0)
        await target.tab.sendCommand(undefined, domain + '.disable').catch(() => {});
    }
  }

  private _findTarget(predicate: (target: Target) => boolean): Target | undefined {
    return [...this._targets.values()].find(predicate);
  }
}

// chrome.debugger gives the CDP error as JSON in the message.
function cdpError(error: Error): { code?: number, message: string } {
  try {
    const { code, message } = JSON.parse(error.message);
    if (typeof message === 'string')
      return { code, message };
  } catch {
  }
  return { message: error.message };
}
