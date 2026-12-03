// @vitest-environment node
//
// Sprint 0.2.20 (desktop TR-5 review, LOW): the main window's open handler
// passed ANY url to shell.openExternal, so a link with another scheme
// (file:, a custom app scheme, javascript:) would be handed to the OS.
// Renderer links are http(s) today; this keeps it that way at the boundary.
import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { externalLinkAllowed } from './externalLink'

describe('externalLinkAllowed', () => {
  it.each(['https://rysh.ai/docs', 'http://localhost:3000/x', 'mailto:support@rysh.ai?subject=hi'])('allows %s', (u) => {
    expect(externalLinkAllowed(u)).toBe(true)
  })

  it.each([
    'file:///Applications/Calculator.app',
    'javascript:alert(1)',
    'zoommtg://zoom.us/join?confno=1',
    'smb://host/share',
    'vscode://file/etc/passwd',
    'data:text/html,<b>x</b>',
    'HTTPS:', // no host
    '',
    'not a url',
    '//rysh.ai/no-scheme',
  ])('refuses %s', (u) => {
    expect(externalLinkAllowed(u)).toBe(false)
  })

  it('is case-insensitive on the scheme', () => {
    expect(externalLinkAllowed('HTTPS://rysh.ai/')).toBe(true)
  })

  it('refuses credentials in an http(s) link', () => {
    expect(externalLinkAllowed('https://user:pass@rysh.ai/')).toBe(false)
  })
})

// The wiring: the main window's open handler checks before handing a link out.
describe('main window open handler', () => {
  it('opens a link externally only when externalLinkAllowed says so', () => {
    const src = readFileSync(join(__dirname, 'main.ts'), 'utf8')
    const handler = src.slice(src.indexOf('setWindowOpenHandler('), src.indexOf("return { action: 'deny' }", src.indexOf('setWindowOpenHandler(')))
    expect(handler).toMatch(/if \(externalLinkAllowed\(details\.url\)\) (void )?shell\.openExternal\(details\.url\)/)
  })
})
