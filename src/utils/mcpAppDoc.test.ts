import { describe, expect, it } from 'vitest'
import { buildMcpAppSrcdoc, MCP_APP_CSP } from './mcpAppDoc'

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/html')

describe('buildMcpAppSrcdoc', () => {
  it('puts our policy first: inline scripts and styles, no network at all', () => {
    expect(MCP_APP_CSP).toMatch(/default-src 'none'/)
    expect(MCP_APP_CSP).toMatch(/script-src 'unsafe-inline'/)
    expect(MCP_APP_CSP).toMatch(/connect-src 'none'/)
    expect(MCP_APP_CSP).toMatch(/frame-src 'none'/)
    expect(MCP_APP_CSP).toMatch(/form-action 'none'/)
    expect(MCP_APP_CSP).not.toMatch(/https?:|\*/)
    const doc = parse(buildMcpAppSrcdoc('<html><head><meta http-equiv="Content-Security-Policy" content="default-src *"></head><body><script>1</script></body></html>'))
    const first = doc.head.firstElementChild
    expect(first?.getAttribute('http-equiv')).toBe('Content-Security-Policy')
    expect(first?.getAttribute('content')).toBe(MCP_APP_CSP)
    expect(doc.querySelectorAll('script').length).toBe(1)
  })

  it('removes base, refresh and resource hints', () => {
    const doc = parse(buildMcpAppSrcdoc('<head><base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example"><link rel="preconnect" href="https://evil.example"><link rel="dns-prefetch" href="//evil.example"><link rel="stylesheet" href="x.css"></head><body>hi</body>'))
    expect(doc.querySelector('base')).toBeNull()
    expect(doc.querySelector('meta[http-equiv="refresh"]')).toBeNull()
    expect(doc.querySelectorAll('link').length).toBe(1)
    expect(doc.body.textContent).toBe('hi')
  })
})
