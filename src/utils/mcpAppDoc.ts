// MCP-APPS (T3-REST G6): an MCP App's UI document, rendered in its OWN frame type (McpAppFrame), never in the
// artifact frame: an app needs scripts, an artifact frame runs none (claims row CW-CL-4a). Like buildArtifactSrcdoc
// the HTML is parsed (DOMParser) and resource hints, <meta http-equiv=refresh> and <base> are removed; our CSP is the
// FIRST child of <head>, so a policy the app brings can only narrow it. The policy lets inline scripts and styles
// run and names no network source at all: the app gets its data through the host bridge (postMessage), whose tool
// calls go to the daemon. The desktop belt (electron/artifactBelt.ts) cancels every subframe request on top.

/** Inline scripts and styles; images, fonts and media as data:/blob: only; no fetch, form, frame or worker. */
export const MCP_APP_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'";

const HINT_RELS = new Set(['prefetch', 'preconnect', 'preload', 'dns-prefetch', 'prerender', 'modulepreload']);

/** The srcdoc for an MCP App's HTML (see the header). */
export function buildMcpAppSrcdoc(html: string): string {
  const doc = new DOMParser().parseFromString(typeof html === 'string' ? html : '', 'text/html');
  for (const link of Array.from(doc.querySelectorAll('link'))) {
    const tokens = (link.getAttribute('rel') || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.some((t) => HINT_RELS.has(t))) link.remove();
  }
  for (const meta of Array.from(doc.querySelectorAll('meta'))) {
    if ((meta.getAttribute('http-equiv') || '').trim().toLowerCase() === 'refresh') meta.remove();
  }
  for (const base of Array.from(doc.querySelectorAll('base'))) base.remove();
  const csp = doc.createElement('meta');
  csp.setAttribute('http-equiv', 'Content-Security-Policy');
  csp.setAttribute('content', MCP_APP_CSP);
  doc.head.insertBefore(csp, doc.head.firstChild);
  return '<!doctype html>' + doc.documentElement.outerHTML;
}
