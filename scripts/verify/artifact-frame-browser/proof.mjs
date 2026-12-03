// T3-7 browser proof (row T3-7, closes ART-3 on web/phone): in real Chrome, an artifact rendered by the real
// ArtifactPanel makes NO network request: not from a script, a fetch, an img/css/prefetch/iframe/object/poster load,
// a meta refresh, a form, or a click on an outward link (HTML a and SVG a). A recorder on 127.0.0.1 logs every
// request it gets; every other host is NOTFOUND in Chrome (--host-resolver-rules), so nothing leaves the machine.
// A positive control (the parent page's own fetch to the recorder) proves the recorder sees requests.
//
//   node proof.mjs <outdir>       env PLAYWRIGHT_CORE=<abs dir of playwright-core>  CHROME_PATH=<abs chrome binary>
// Both are required; there is no fallback. rc 0 = every check PASS; rc 1 = a FAIL; rc 2 = usage / setup error.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const outdir = process.argv[2];
const pwDir = process.env.PLAYWRIGHT_CORE;
const chrome = process.env.CHROME_PATH;
if (!outdir || !path.isAbsolute(outdir) || !pwDir || !path.isAbsolute(pwDir) || !chrome || !path.isAbsolute(chrome)) {
  console.error('usage: PLAYWRIGHT_CORE=<abs> CHROME_PATH=<abs> node proof.mjs <abs outdir>');
  process.exit(2);
}
fs.mkdirSync(outdir, { recursive: true });
const { chromium } = createRequire(path.join(pwDir, 'package.json'))('playwright-core');

// Build the harness: the real panel + the real tailwind CSS.
const bin = (n) => path.join(root, 'node_modules/.bin', n);
execFileSync(bin('esbuild'), [path.join(here, 'entry.tsx'), '--bundle', '--format=iife', '--jsx=automatic', '--loader:.css=empty',
  '--define:process.env.NODE_ENV="production"', `--outfile=${path.join(outdir, 'app.js')}`, '--log-level=warning'], { cwd: root, stdio: 'inherit' });
execFileSync(bin('tailwindcss'), ['-c', path.join(root, 'tailwind.config.js'), '-i', path.join(root, 'src/index.css'), '-o', path.join(outdir, 'app.css')], { cwd: root, stdio: 'ignore' });

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const hits = [];
const recorder = http.createServer((req, res) => {
  hits.push(req.url);
  res.writeHead(200, { 'Content-Type': 'text/html', 'Access-Control-Allow-Origin': '*' });
  res.end('<p>reached</p>');
});
const R = await listen(recorder);
const at = (p) => `http://127.0.0.1:${R}/${p}`;

const artifact = `<html><head><title>proof</title>
<link rel="stylesheet" href="${at('css')}">
<link rel="prefetch" href="${at('prefetch')}">
<link rel="preload" as="image" href="${at('preload')}">
<meta http-equiv="refresh" content="0;url=${at('refresh')}">
<style>@import url(${at('import')}); body{background:url(${at('bg')})}</style>
</head><body>
<p id="ok">ARTIFACT-OK</p>
<script>document.body.insertAdjacentHTML('beforeend','<p id=ran>ran</p>');fetch('${at('fetch')}');new Image().src='${at('script-img')}';</script>
<img src="${at('img')}"><img srcset="${at('srcset')} 2x">
<iframe src="${at('iframe')}"></iframe><object data="${at('object')}"></object><video poster="${at('poster')}"></video>
<form action="${at('form')}"><button id="sub">send</button></form>
<p><a id="out" href="${at('nav')}">outward link</a> <a id="blank" href="${at('nav-blank')}" target="_blank">new tab</a> <a id="top" href="${at('nav-top')}" target="_top">top</a></p>
<svg width="60" height="24"><a id="svgout" href="${at('svgnav')}"><rect id="svgrect" width="60" height="24" fill="red"/></a></svg>
<p><a id="frag" href="#ok">fragment link</a></p>
</body></html>`;

const ui = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  const send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
  if (u === '/') return send('text/html', `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script>fetch('${at('control')}',{mode:'no-cors'})</script><script src="/app.js"></script></body></html>`);
  if (u === '/app.js') return send('text/javascript', fs.readFileSync(path.join(outdir, 'app.js')));
  if (u === '/app.css') return send('text/css', fs.readFileSync(path.join(outdir, 'app.css')));
  if (u === '/api/panes/p1/artifacts') return send('application/json', JSON.stringify({ artifacts: [{ name: 'proof.html', size: artifact.length, mtime: '2026-11-26T00:00:00Z' }] }));
  if (u === '/api/panes/p1/artifacts/proof.html') return send('application/json', JSON.stringify({ name: 'proof.html', size: artifact.length, html: artifact }));
  res.writeHead(404); res.end();
});
const U = await listen(ui);

const browser = await chromium.launch({ executablePath: chrome, headless: true,
  args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-first-run', '--no-default-browser-check'] });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`); };
const settle = () => new Promise((r) => setTimeout(r, 1500));

async function open(label, mobile) {
  const ctx = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`http://127.0.0.1:${U}/${mobile ? '?mobile=1' : ''}`);
  const el = await page.waitForSelector('iframe[title="proof.html"]', { timeout: 10000 });
  const frame = await el.contentFrame();
  await frame.waitForSelector('#ok', { timeout: 10000 });
  return { ctx, page, el, frame };
}

for (const [label, mobile] of [['phone 390x844', true], ['desktop browser 1280x800', false]]) {
  hits.length = 0;
  const { ctx, page, el, frame } = await open(label, mobile);
  await settle();
  check(`${label}: positive control (parent fetch reaches the recorder)`, hits.includes('/control'), `hits=${JSON.stringify(hits)}`);
  check(`${label}: iframe sandbox="" exactly`, (await el.getAttribute('sandbox')) === '');
  check(`${label}: artifact rendered`, (await frame.textContent('#ok')) === 'ARTIFACT-OK');
  check(`${label}: script did not run`, (await frame.$('#ran')) === null);
  const loads = hits.filter((h) => h !== '/control');
  check(`${label}: no load/fetch/refresh request from the artifact`, loads.length === 0, `hits=${JSON.stringify(loads)}`);
  if (mobile) {
    const box = await el.boundingBox();
    check(`${label}: frame gets the full width`, !!box && box.width >= 390 * 0.95, `width=${box && Math.round(box.width)}`);
    await page.screenshot({ path: path.join(outdir, 'phone-390x844.png') });
  }
  await ctx.close();

  for (const id of ['out', 'blank', 'top', 'svgrect', 'sub', 'frag']) {
    hits.length = 0;
    const o = await open(label, mobile);
    await o.frame.click(`#${id}`, { timeout: 5000, force: true }).catch((e) => console.log(`  (click #${id}: ${String(e).split('\n')[0]})`));
    await settle();
    const after = hits.filter((h) => h !== '/control');
    const frameUrl = o.el ? await o.el.contentFrame().then((f) => f?.url() ?? '(gone)').catch(() => '(gone)') : '(gone)';
    const pages = o.ctx.pages().length;
    check(`${label}: click #${id} makes no request and leaves the frame on the artifact`, after.length === 0 && frameUrl.startsWith('about:srcdoc') && pages === 1 && o.page.url().startsWith(`http://127.0.0.1:${U}/`),
      `hits=${JSON.stringify(after)} frame=${frameUrl} pages=${pages}`);
    await o.ctx.close();
  }
}
await browser.close();
recorder.close(); ui.close();
const failed = results.filter((r) => !r.ok).length;
fs.writeFileSync(path.join(outdir, 'result.json'), JSON.stringify({ failed, passed: results.length - failed, results }, null, 2) + '\n');
console.log(`${failed === 0 ? 'ALL PASS' : 'FAILED'}: ${results.length - failed}/${results.length}`);
process.exit(failed === 0 ? 0 : 1);
