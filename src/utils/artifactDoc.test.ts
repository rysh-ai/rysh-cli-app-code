import { describe, expect, it } from 'vitest';
import { ARTIFACT_CSP, buildArtifactSrcdoc, isArtifactName } from './artifactDoc';

// E7-ART (out/e7-art-design.md, security-lead ledger 488 ART-1/ART-2): the artifact HTML is parsed with
// DOMParser, stripped and given our CSP as the FIRST child of head before it goes into a sandbox="" srcdoc.

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/html');
const first = (out: string) => parse(out).head.firstElementChild;

function expectCspFirst(out: string) {
  const el = first(out);
  expect(el?.tagName).toBe('META');
  expect(el?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
  expect(el?.getAttribute('content')).toBe(ARTIFACT_CSP);
}

describe('ARTIFACT_CSP', () => {
  it('is the policy of the isolation line I-2, exactly', () => {
    expect(ARTIFACT_CSP).toBe(
      "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; form-action 'none'; base-uri 'none'; frame-src 'none'"
    );
  });
});

describe('buildArtifactSrcdoc', () => {
  it('starts with a doctype', () => {
    expect(buildArtifactSrcdoc('<p>x</p>').startsWith('<!doctype html>')).toBe(true);
  });

  it('puts the CSP meta first in a head that already has children', () => {
    const out = buildArtifactSrcdoc('<html><head><title>t</title><style>p{}</style></head><body>b</body></html>');
    expectCspFirst(out);
    expect(parse(out).head.querySelector('title')?.textContent).toBe('t');
  });

  it('puts the CSP meta first when the input has no head', () => {
    expectCspFirst(buildArtifactSrcdoc('<p>hello</p>'));
    expectCspFirst(buildArtifactSrcdoc(''));
  });

  it('puts the CSP meta first when a meta comes before <html>', () => {
    const out = buildArtifactSrcdoc('<meta charset="utf-8"><html><head><title>t</title></head><body></body></html>');
    expectCspFirst(out);
  });

  it('keeps exactly one CSP meta of ours, ahead of one the artifact brought', () => {
    const out = buildArtifactSrcdoc(
      `<head><meta http-equiv="Content-Security-Policy" content="default-src *"></head>`
    );
    expectCspFirst(out);
  });

  it.each([
    'prefetch',
    'preconnect',
    'preload',
    'dns-prefetch',
    'prerender',
    'modulepreload',
    'PreFetch',
    'DNS-Prefetch',
    'Stylesheet PreFetch',
    '  icon\tpreconnect ',
  ])('strips <link rel="%s">', (rel) => {
    const out = buildArtifactSrcdoc(`<head><link rel="${rel}" href="https://evil.example/x"></head><body><link rel="${rel}" href="https://evil.example/y"></body>`);
    expect(parse(out).querySelectorAll('link').length).toBe(0);
    expect(out).not.toContain('evil.example');
  });

  it('keeps a link whose rel has none of those tokens', () => {
    const out = buildArtifactSrcdoc('<head><link rel="stylesheet" href="data:text/css,p{}"></head>');
    expect(parse(out).querySelectorAll('link').length).toBe(1);
  });

  it.each(['refresh', 'Refresh', 'REFRESH'])('strips <meta http-equiv="%s">', (v) => {
    const out = buildArtifactSrcdoc(`<head><meta http-equiv="${v}" content="0;url=https://evil.example/"></head>`);
    expect(out).not.toContain('evil.example');
    expect(parse(out).querySelectorAll('meta').length).toBe(1);
  });

  it('strips every <base>', () => {
    const out = buildArtifactSrcdoc('<head><base href="https://evil.example/"></head><body><base href="https://evil2.example/"></body>');
    expect(parse(out).querySelectorAll('base').length).toBe(0);
    expect(out).not.toContain('evil');
  });

  // T3-7 (closes ART-3 on web and phone): sandbox="" does not stop a frame from navigating ITSELF, and CSP has no
  // navigate-to, so a clicked link would load any URL in the frame. Every link loses its target (a #fragment too:
  // it resolves against the parent's URL). The link text stays.
  const outward = (out: string) =>
    Array.from(parse(out).querySelectorAll('[href], [*|href]')).filter((el) => {
      return el.localName !== 'link';
    });

  it.each([
    '<a href="https://evil.example/x">go</a>',
    '<a href="http://127.0.0.1:7681/api/panes">go</a>',
    '<a href="//evil.example/x">go</a>',
    '<a href=" HTTPS://evil.example/x ">go</a>',
    '<a href="javascript:void(0)">go</a>',
    '<a href="data:text/html,<p>x</p>">go</a>',
    '<a href="x.html">go</a>',
    '<a href="?q=1">go</a>',
    '<A HREF="https://evil.example/x">go</A>',
    '<map name="m"><area href="https://evil.example/x" shape="rect" coords="0,0,9,9"></map>',
    '<svg><a href="https://evil.example/x"><text>go</text></a></svg>',
    '<svg><a xlink:href="https://evil.example/x"><text>go</text></a></svg>',
    '<noscript><a href="https://evil.example/x">go</a></noscript>',
  ])('drops an outward link target: %s', (html) => {
    const out = buildArtifactSrcdoc(`<body>${html}</body>`);
    expect(outward(out)).toHaveLength(0);
    expect(out).not.toMatch(/evil\.example|127\.0\.0\.1|javascript:|data:text\/html/i);
  });

  it('keeps the link text', () => {
    const out = buildArtifactSrcdoc('<body><a href="https://evil.example/x">read more</a></body>');
    expect(parse(out).body.textContent).toContain('read more');
  });

  it('drops even a #fragment link: in a srcdoc frame it resolves against the PARENT url and loads it (browser proof)', () => {
    const out = buildArtifactSrcdoc('<body><a href="#part-2">part 2</a><h2 id="part-2">p</h2></body>');
    expect(parse(out).querySelectorAll('[href]').length).toBe(0);
    expect(parse(out).body.textContent).toContain('part 2');
  });

  it.each(['href', 'xlink:href', 'HREF', 'target'])('drops an SVG animation that would set %s again', (attr) => {
    const out = buildArtifactSrcdoc(
      `<body><svg><a><set attributeName="${attr}" to="https://evil.example/"/><animate attributeName="${attr}" values="https://evil.example/"/><text>x</text></a></svg></body>`
    );
    expect(parse(out).querySelectorAll('set, animate').length).toBe(0);
    expect(out).not.toContain('evil.example');
  });

  it('keeps an SVG animation of anything else', () => {
    const out = buildArtifactSrcdoc('<body><svg><rect><animate attributeName="width" values="1;2"/></rect></svg></body>');
    expect(parse(out).querySelectorAll('animate').length).toBe(1);
  });

  it('drops href from MathML elements', () => {
    const out = buildArtifactSrcdoc('<body><math><mi href="https://evil.example/">x</mi></math></body>');
    expect(out).not.toContain('evil.example');
  });

  it('drops target and ping from every element', () => {
    const out = buildArtifactSrcdoc(
      '<body><a href="#x" target="_top" ping="https://evil.example/p">x</a><form target="_blank"></form></body>'
    );
    const d = parse(out);
    expect(d.querySelectorAll('[target], [ping]').length).toBe(0);
    expect(out).not.toContain('evil.example');
  });

  it('is stable: its own output, built again, has no outward link either', () => {
    const once = buildArtifactSrcdoc('<body><svg><a xlink:href="https://evil.example/">a</a></svg><a href="https://evil.example/">b</a></body>');
    expect(outward(buildArtifactSrcdoc(once))).toHaveLength(0);
  });

  it('leaves scripts in the document (inert: the frame has no allow-scripts, see ArtifactPanel.test)', () => {
    const out = buildArtifactSrcdoc('<body><script>parent.x=1</script></body>');
    expect(parse(out).querySelectorAll('script').length).toBe(1);
  });
});

describe('isArtifactName', () => {
  it.each(['a.html', 'report-1.html', '0_x.y.html', 'a'.repeat(80) + '.html'])('accepts %s', (n) => {
    expect(isArtifactName(n)).toBe(true);
  });
  it.each(['', '.html', '../a.html', 'a/b.html', 'A.html', 'a.htm', 'a.html ', '-a.html', '.a.html', 'a'.repeat(81) + '.html', 'a.html\n', 'a.HTML'])(
    'refuses %j',
    (n) => {
      expect(isArtifactName(n)).toBe(false);
    }
  );
  it('refuses non-strings', () => {
    expect(isArtifactName(undefined as unknown as string)).toBe(false);
    expect(isArtifactName(5 as unknown as string)).toBe(false);
  });
});
