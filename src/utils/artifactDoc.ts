// E7-ART (out/e7-art-design.md, isolation line I-1/I-2; security-lead ledger 488 ART-1/ART-2).
//
// An agent's HTML artifact is rendered only as the srcdoc of an <iframe sandbox=""> (no scripts, opaque
// origin). Before that, the HTML is PARSED (DOMParser, never a regex) and:
//   - every <link> whose rel has a resource-hint token is removed (dns-prefetch is not CSP-governed in Chromium);
//   - every <meta http-equiv=refresh> and every <base> is removed;
//   - our CSP meta is inserted as the FIRST child of <head>, ahead of anything the artifact brought. Policies only
//     intersect, so nothing later in the document can widen it.
// T3-7 (closes ART-3 on web and phone): sandbox="" does not stop a frame navigating ITSELF and CSP has no navigate-to,
// so a clicked link would load its URL (proved in Chrome: scripts/verify/artifact-frame-browser). Every a/area (any
// namespace) and every MathML element loses href, xlink:href; every element loses target and ping; an SVG
// <set>/<animate*> that would set an href or target again is removed. A #fragment goes too: in a srcdoc frame it
// resolves against the parent's URL. Then the output is parsed again until that brings nothing new back.

/** The policy of I-2: no network at all; images, fonts and media as data: only; inline styles. */
export const ARTIFACT_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src data:; form-action 'none'; base-uri 'none'; frame-src 'none'";

const HINT_RELS = new Set(['prefetch', 'preconnect', 'preload', 'dns-prefetch', 'prerender', 'modulepreload']);

const XLINK_NS = 'http://www.w3.org/1999/xlink';
const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';
const LINK_ELEMENTS = new Set(['a', 'area']);
const SMIL_ELEMENTS = new Set(['set', 'animate', 'animatemotion', 'animatetransform', 'animatecolor']);

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,79}\.html$/;

/** True for a valid artifact name (the daemon's pattern plus ".html"). */
export function isArtifactName(s: unknown): s is string {
  return typeof s === 'string' && NAME_RE.test(s);
}

function parse(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

/** Every rule of the header except the CSP, applied in place. */
function strip(doc: Document): void {
  for (const link of Array.from(doc.querySelectorAll('link'))) {
    const tokens = (link.getAttribute('rel') || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.some((t) => HINT_RELS.has(t))) link.remove();
  }
  for (const meta of Array.from(doc.querySelectorAll('meta'))) {
    if ((meta.getAttribute('http-equiv') || '').trim().toLowerCase() === 'refresh') meta.remove();
  }
  for (const base of Array.from(doc.querySelectorAll('base'))) base.remove();

  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    const local = el.localName.toLowerCase();
    if (SMIL_ELEMENTS.has(local)) {
      const attr = (el.getAttribute('attributeName') || '').trim().toLowerCase();
      if (attr.endsWith('href') || attr === 'target') {
        el.remove();
        continue;
      }
    }
    if (LINK_ELEMENTS.has(local) || el.namespaceURI === MATHML_NS) {
      el.removeAttribute('href');
      el.removeAttributeNS(XLINK_NS, 'href');
    }
    el.removeAttribute('target');
    el.removeAttribute('ping');
  }
}

/** The artifact as plain text, for HTML whose serialization does not settle (never expected). */
function textOnly(html: string): Document {
  const doc = parse('');
  const pre = doc.createElement('pre');
  pre.textContent = html;
  doc.body.appendChild(pre);
  return doc;
}

/** The sanitized srcdoc for an artifact's HTML (see the header). */
export function buildArtifactSrcdoc(html: string): string {
  const src = typeof html === 'string' ? html : '';
  let doc = parse(src);
  strip(doc);
  // The frame parses what we serialize. Parse and strip our own output until that changes nothing, so markup that
  // only becomes a link on a second parse is stripped too.
  for (let pass = 0; ; pass++) {
    const out = doc.documentElement.outerHTML;
    const again = parse(out);
    strip(again);
    if (again.documentElement.outerHTML === out) break;
    if (pass === 2) {
      doc = textOnly(src);
      break;
    }
    doc = again;
  }

  // The HTML parser always yields a head; make sure regardless.
  let head = doc.head;
  if (!head) {
    head = doc.createElement('head');
    doc.documentElement.insertBefore(head, doc.documentElement.firstChild);
  }
  const csp = doc.createElement('meta');
  csp.setAttribute('http-equiv', 'Content-Security-Policy');
  csp.setAttribute('content', ARTIFACT_CSP);
  head.insertBefore(csp, head.firstChild);

  return '<!doctype html>' + doc.documentElement.outerHTML;
}
