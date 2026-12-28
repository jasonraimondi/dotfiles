import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseScheme, notificationState, storedScheme, turnNotificationsOff, turnNotificationsOn,
} from '../agent-pages/settings.mjs';

const style = { colorScheme: '' };

/** A browser with nothing stored. `answer` is what the user does with its question about notifications. */
function browser({
  secure = true,
  permission = 'default',
  answer = permission,
  supported = true,
}: { secure?: boolean; permission?: string; answer?: string; supported?: boolean } = {}) {
  const stored = new Map<string, string>();
  const Notification = {
    permission,
    async requestPermission() {
      if (this.permission === 'default') this.permission = answer;
      return this.permission;
    },
  };
  if (supported) Object.assign(globalThis, { Notification });
  else delete (globalThis as { Notification?: unknown }).Notification;
  Object.assign(globalThis, {
    isSecureContext: secure,
    document: { documentElement: { style } },
  });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    },
  });
  return Notification;
}

beforeEach(() => void browser());

test('a chosen theme shows at once, and the system takes over when the choice is gone', () => {
  chooseScheme('dark');
  assert.equal(style.colorScheme, 'dark');
  assert.equal(storedScheme(), 'dark');
  chooseScheme('');
  assert.equal(style.colorScheme, '');
  assert.equal(storedScheme(), null);
});

test('notifications allowed before there was a setting stay on', () => {
  browser({ permission: 'granted' });
  assert.equal(notificationState(), 'on');
});

test('notifications go off and on again without a change of the permission', async () => {
  const { permission } = browser({ permission: 'granted' });
  turnNotificationsOff();
  assert.equal(notificationState(), 'off');
  assert.equal(permission, 'granted');
  await turnNotificationsOn();
  assert.equal(notificationState(), 'on');
});

test('notifications are on only once the browser allows them', async () => {
  for (const [answer, state] of [['granted', 'on'], ['default', 'off'], ['denied', 'blocked']]) {
    browser({ answer });
    assert.equal(notificationState(), 'off');
    await turnNotificationsOn();
    assert.equal(notificationState(), state, `after the answer ${answer}`);
  }
});

test('a stored choice does not count once the browser takes its permission back', async () => {
  const notification = browser({ answer: 'granted' });
  await turnNotificationsOn();
  notification.permission = 'default';
  assert.equal(notificationState(), 'off');
});

test('it says why notifications cannot be turned on here', () => {
  // A browser reports "denied" on an insecure address, where its settings cannot change that.
  browser({ secure: false, permission: 'denied' });
  assert.equal(notificationState(), 'insecure');
  browser({ supported: false });
  assert.equal(notificationState(), 'unsupported');
  browser({ permission: 'denied' });
  assert.equal(notificationState(), 'blocked');
});
