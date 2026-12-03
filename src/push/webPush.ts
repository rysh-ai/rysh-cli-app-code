import { apiFetch } from '../utils/auth';
import { getServerBase } from '../utils/serverBase';

// W5 (rysh W-G1), browser half: "Notify me on this device". The daemon (rysh-cli internal/web push_api.go)
// gives the rysh server's VAPID key and keeps this browser's subscription on its own machine; its needs-you
// push sink then asks the server to deliver. /sw.js is the service worker at the daemon root.

const OFF = 'Notifications are turned off on this rysh (notify.needs_you.push).';

// FL-3: under rysh.ai's /fleet/ (a server base is set) the bundle runs on the rysh.ai origin, where /sw.js is
// rysh.ai's own worker and the CSP keeps worker-src and manifest-src at 'none' (FL3-2). Push is not offered there.
export function pushSupported(): boolean {
  if (getServerBase()) return false;
  return typeof navigator !== 'undefined' && !!navigator.serviceWorker && typeof PushManager !== 'undefined' && typeof Notification !== 'undefined';
}

/** base64url (no padding) to bytes, for applicationServerKey. */
export function urlBase64ToUint8Array(s: string): Uint8Array {
  const b64 = (s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.register('/sw.js', { scope: '/' });
}

/** Turns notifications on for this browser. Throws a sentence the UI shows as is. */
export async function enablePush(): Promise<void> {
  if (!pushSupported()) throw new Error('This browser cannot show notifications from rysh.');
  if (Notification.permission !== 'granted') {
    const p = await Notification.requestPermission();
    if (p !== 'granted') throw new Error('Notifications are blocked for this site in the browser settings.');
  }
  const keyResp = await apiFetch('/api/push/key');
  if (keyResp.status === 404) throw new Error(OFF);
  if (!keyResp.ok) throw new Error('The rysh server did not give a notification key.');
  const { public_key: key } = (await keyResp.json()) as { public_key?: string };
  if (!key) throw new Error('The rysh server did not give a notification key.');
  const reg = await registration();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) });
  const json = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  const resp = await apiFetch('/api/push/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: json.endpoint, keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth } }),
  });
  if (!resp.ok) {
    await sub.unsubscribe();
    throw new Error(resp.status === 404 ? OFF : 'rysh could not keep this browser for notifications.');
  }
}

/** Turns notifications off for this browser (here and on the daemon). */
export async function disablePush(): Promise<void> {
  if (!pushSupported()) return;
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  await apiFetch('/api/push/unsubscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint }),
  });
}

/** Whether this browser has a live subscription. */
export async function pushEnabled(): Promise<boolean> {
  if (!pushSupported()) return false;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return !!(reg && (await reg.pushManager.getSubscription()));
}
