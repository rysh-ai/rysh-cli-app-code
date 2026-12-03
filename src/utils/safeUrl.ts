// FL-3 (security-lead ledger 426, FL3-1): a link built from daemon or relayed sandbox data is shown only when it is an
// absolute http(s) URL with no user:password part; anything else (javascript:, data:, file:, relative, malformed) gives
// '' so the caller renders no link. Under FL-3 the bundle runs on the rysh.ai origin, so a javascript: href would run
// there.
export function httpUrl(raw: string): string {
  if (typeof raw !== 'string' || raw === '' || raw !== raw.trim()) return '';
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return '';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
  if (u.username || u.password) return '';
  return raw;
}
