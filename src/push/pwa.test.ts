import { existsSync, readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';

// G1b (0.2.20, phone needs-you part 2): the web UI installs as an app on a phone ("Add to Home Screen"), so the
// W5 notifications and the reply box live in their own window. public/ is copied to the daemon's embedded
// root (rysh-cli internal/web/static), which serves /manifest.webmanifest and /icons/* as app shell.
const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));

function pngSize(path: string): [number, number] {
  const b = readFileSync(path);
  expect(b.subarray(1, 4).toString()).toBe('PNG');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('PWA manifest', () => {
  it('names the app, starts at the UI root and opens standalone', () => {
    // 'Rysh', as the window title and the desktop app (desktop review).
    expect(manifest.name).toBe('Rysh');
    expect(manifest.short_name).toBe('Rysh');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(manifest.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('has 192 and 512 px PNG icons that exist at those sizes, one maskable', () => {
    const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
    for (const icon of manifest.icons as Array<{ src: string; sizes: string; type: string }>) {
      expect(icon.type).toBe('image/png');
      expect(icon.src.startsWith('/icons/')).toBe(true);
      const file = 'public' + icon.src;
      expect(existsSync(file), file).toBe(true);
      const [w, h] = pngSize(file);
      expect(`${w}x${h}`).toBe(icon.sizes);
    }
    expect(manifest.icons.some((i: { purpose?: string }) => (i.purpose || '').includes('maskable'))).toBe(true);
  });

  it('index.html links the manifest, the theme colour and the iOS home-screen icon and title', () => {
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain(`<meta name="theme-color" content="${manifest.theme_color}" />`);
    expect(html).toContain('<link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon-180.png" />');
    expect(pngSize('public/icons/apple-touch-icon-180.png')).toEqual([180, 180]);
    expect(html).toContain('<meta name="mobile-web-app-capable" content="yes" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Rysh" />');
  });
});
