import { describe, expect, test } from 'bun:test';
import { checkCdpMethod } from '../../src/cdpPolicy';

describe('CDP browser-state policy', () => {
  test('rejects commands that mutate browser-wide state', () => {
    for (const method of [
      'Storage.setCookies',
      'Storage.clearCookies',
      'Network.clearBrowserCookies',
      'Network.clearBrowserCache',
      'Browser.grantPermissions',
      'Browser.resetPermissions',
      'Browser.setPermission',
      'Target.attachToTarget',
      'Target.activateTarget',
    ]) {
      expect(() => checkCdpMethod(method)).toThrow(`${method} is not allowed`);
    }
  });

  test('allows page-scoped commands', () => {
    expect(() => checkCdpMethod('Runtime.evaluate')).not.toThrow();
    expect(() => checkCdpMethod('Page.navigate')).not.toThrow();
    expect(() => checkCdpMethod('Network.enable')).not.toThrow();
  });
});
