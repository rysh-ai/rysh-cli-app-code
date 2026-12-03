import { readFileSync } from 'fs';
import { describe, expect, it, vi } from 'vitest';

// public/sw.js (served at the daemon root as /sw.js): shows the server's generic text, tags by pane so a newer
// alert replaces an older one, and a click opens /?pane=<id> (only a pane-id-shaped value) in an open rysh tab
// or a new one.
const src = readFileSync('public/sw.js', 'utf8');

function loadSW() {
  const handlers: Record<string, (e: unknown) => void> = {};
  const showNotification = vi.fn(async () => undefined);
  const client = { url: 'https://host/', focus: vi.fn(async () => client), navigate: vi.fn(async () => client) };
  const clients = { matchAll: vi.fn(async () => [] as unknown[]), openWindow: vi.fn(async () => null) };
  const self = { addEventListener: (t: string, fn: (e: unknown) => void) => (handlers[t] = fn), registration: { showNotification }, clients };
  new Function('self', 'clients', src)(self, clients);
  return { handlers, showNotification, clients, client };
}

describe('service worker', () => {
  it('push: shows title/body, tags by pane, keeps the ids as data', async () => {
    const { handlers, showNotification } = loadSW();
    let wait: Promise<unknown> = Promise.resolve();
    handlers.push({ data: { json: () => ({ title: 'rysh', body: 'An agent needs you', data: { kind: 'needs_you', pane: 'p-7' } }) }, waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
    expect(showNotification).toHaveBeenCalledWith('rysh', { body: 'An agent needs you', tag: 'pane-p-7', renotify: true, data: { kind: 'needs_you', pane: 'p-7' } });
  });

  it('click with a rysh tab open: posts {type, pane} to it and focuses it (no reload, no navigate)', async () => {
    const a = loadSW();
    const tab = { url: 'https://host/', focus: vi.fn(async () => tab), postMessage: vi.fn(), navigate: vi.fn() };
    a.clients.matchAll.mockResolvedValue([tab]);
    let wait: Promise<unknown> = Promise.resolve();
    const close = vi.fn();
    a.handlers.notificationclick({ notification: { close, data: { pane: 'p-7' } }, waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
    expect(close).toHaveBeenCalled();
    expect(tab.postMessage).toHaveBeenCalledWith({ type: 'rysh-push-open', pane: 'p-7' });
    expect(tab.focus).toHaveBeenCalled();
    expect(tab.navigate).not.toHaveBeenCalled();
    expect(a.clients.openWindow).not.toHaveBeenCalled();
  });

  it('click with no tab open: opens /?pane=<id>; a bad pane value opens /', async () => {
    let wait: Promise<unknown> = Promise.resolve();
    const a = loadSW();
    a.handlers.notificationclick({ notification: { close: vi.fn(), data: { pane: 'p-7' } }, waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
    expect(a.clients.openWindow).toHaveBeenCalledWith('/?pane=p-7');
    const b = loadSW();
    b.handlers.notificationclick({ notification: { close: vi.fn(), data: { pane: 'javascript:alert(1)' } }, waitUntil: (p: Promise<unknown>) => (wait = p) });
    await wait;
    expect(b.clients.openWindow).toHaveBeenCalledWith('/');
  });
});
