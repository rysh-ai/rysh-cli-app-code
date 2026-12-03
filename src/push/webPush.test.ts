import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// W5 (rysh W-G1), browser half: "Notify me on this device". The daemon hands out the rysh server's VAPID key
// (/api/push/key) and keeps the subscription on its own machine (/api/push/subscribe); the service worker is
// /sw.js at the daemon root. Nothing here talks to the rysh server directly.
const apiFetch = vi.fn();
vi.mock('../utils/auth', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));
import { disablePush, enablePush, pushSupported, urlBase64ToUint8Array } from './webPush';

const sub = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/a',
  toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/a', keys: { p256dh: 'BK', auth: 'AU' } }),
  unsubscribe: vi.fn(async () => true),
};
const pushManager = { subscribe: vi.fn(async () => sub), getSubscription: vi.fn(async () => sub) };
const register = vi.fn(async () => ({ pushManager }));

beforeEach(() => {
  apiFetch.mockReset();
  register.mockClear();
  pushManager.subscribe.mockClear();
  sub.unsubscribe.mockClear();
  vi.stubGlobal('navigator', { serviceWorker: { register, ready: Promise.resolve({ pushManager }) } });
  vi.stubGlobal('PushManager', function PushManager() {});
  vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(async () => 'granted') });
});
afterEach(() => vi.unstubAllGlobals());

describe('webPush', () => {
  it('pushSupported needs a service worker, PushManager and Notification', () => {
    expect(pushSupported()).toBe(true);
    vi.stubGlobal('navigator', {});
    expect(pushSupported()).toBe(false);
  });

  it('enablePush: permission, the daemon key, subscribe, then hand the subscription to the daemon', async () => {
    apiFetch.mockImplementation(async (path: string) =>
      path === '/api/push/key' ? new Response(JSON.stringify({ public_key: 'BPUB' })) : new Response(null, { status: 204 }));
    await enablePush();
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array('BPUB') });
    const [path, init] = apiFetch.mock.calls[1];
    expect(path).toBe('/api/push/subscribe');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ endpoint: sub.endpoint, keys: { p256dh: 'BK', auth: 'AU' } });
  });

  it('enablePush fails clearly when permission is refused or the daemon has push off', async () => {
    vi.stubGlobal('Notification', { permission: 'default', requestPermission: vi.fn(async () => 'denied') });
    await expect(enablePush()).rejects.toThrow('Notifications are blocked');
    vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() });
    apiFetch.mockResolvedValue(new Response('{}', { status: 404 }));
    await expect(enablePush()).rejects.toThrow('turned off on this rysh');
  });

  it('disablePush unsubscribes in the browser and tells the daemon to forget it', async () => {
    apiFetch.mockResolvedValue(new Response(null, { status: 204 }));
    await disablePush();
    expect(sub.unsubscribe).toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledWith('/api/push/unsubscribe', expect.objectContaining({ method: 'POST', body: JSON.stringify({ endpoint: sub.endpoint }) }));
  });

  it('urlBase64ToUint8Array decodes base64url without padding', () => {
    expect(Array.from(urlBase64ToUint8Array('AQID_-8'))).toEqual([1, 2, 3, 255, 239]);
  });
});

describe('FL-3: no push under rysh.ai /fleet/ (FL3-2: worker-src and manifest-src none)', () => {
  it('pushSupported is false while a server base is set, so no service worker is registered there', async () => {
    const { setServerBase, clearServerBase } = await import('../utils/serverBase');
    const { pushSupported, enablePush } = await import('./webPush');
    const register = vi.fn();
    vi.stubGlobal('navigator', { serviceWorker: { register } });
    vi.stubGlobal('PushManager', function PushManager() {});
    vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() });
    expect(pushSupported()).toBe(true);
    setServerBase({ http: '/api/v1/workspaces/w/sandboxes/s/web/', wsUrl: 'wss://rysh.ai/x', protocols: async () => [] });
    try {
      expect(pushSupported()).toBe(false);
      await expect(enablePush()).rejects.toThrow();
      expect(register).not.toHaveBeenCalled();
    } finally {
      clearServerBase();
      vi.unstubAllGlobals();
    }
  });
});
