// Which links the desktop app hands to the OS (shell.openExternal). The main
// window's open handler used to pass ANY url, so a file:, custom-app or
// javascript: link from a pane would have reached the OS (desktop TR-5 review,
// LOW, sprint 0.2.20). Only web links and mail go out; a web link with
// credentials in it is refused too.

const ALLOWED = new Set(['https:', 'http:', 'mailto:'])

export function externalLinkAllowed(raw: string): boolean {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (!ALLOWED.has(u.protocol)) return false
  if (u.protocol === 'mailto:') return u.pathname !== ''
  return u.hostname !== '' && u.username === '' && u.password === ''
}
