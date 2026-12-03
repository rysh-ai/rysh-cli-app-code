// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
const handlers = new Map<string, (...args: any[]) => any>()
const state = vi.hoisted(() => ({ exec: vi.fn(), handle: vi.fn(), remove: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: state.handle, removeHandler: state.remove } }))
vi.mock('node:child_process', () => ({ execFile: state.exec }))
import {
  CliUsageHistoryRunner, decodeUsageHistory, parseUsageDays, parseUsageWindow, registerUsageHistoryHandlers, usageHistoryArgs,
  type UsageHistoryRunner,
} from './usageHistory'

// The shape rysh-cli dev's `rysh usage history --json` prints (cmd/rysh/usage_history_cmd.go, usagehist.Scan).
const ROW = {
  day: '2026-11-22', harness: 'claude', model: 'claude-opus-5-5', workspace: '/work/project',
  in_tokens: 1200, out_tokens: 340, cache_read: 50000, cache_write: 2000, replies: 7,
  list_cost_micro_usd: 412345, cost_known: true,
}
const SCAN = { from: '2026-10-24', to: '2026-11-22', rows: [ROW], files: 3, unreadable_lines: 0, long_lines: 0 }

type ExecCb = (error: unknown, stdout: string, stderr: string) => void
const answer = (error: unknown, stdout: string, stderr = '') =>
  state.exec.mockImplementation((_bin: string, _args: string[], _opts: unknown, cb: ExecCb) => {
    queueMicrotask(() => cb(error, stdout, stderr))
    return { stdin: { on: vi.fn(), end: vi.fn() }, kill: vi.fn() }
  })

beforeEach(() => { handlers.clear(); vi.clearAllMocks(); state.handle.mockImplementation((name, handler) => handlers.set(name, handler)) })

describe('usage history argv and days', () => {
  it('runs the headless CLI form for the chosen window', () => {
    expect(usageHistoryArgs(7)).toEqual(['usage', 'history', '--days', '7', '--json'])
    expect(usageHistoryArgs(90)).toEqual(['usage', 'history', '--days', '90', '--json'])
  })

  it('accepts only the windows the CLI accepts', () => {
    expect(parseUsageDays(7)).toBe(7)
    expect(parseUsageDays(30)).toBe(30)
    expect(parseUsageDays(90)).toBe(90)
    for (const bad of [0, 1, 31, '30', '7; rm -rf /', null, undefined, 30.5, -7]) {
      expect(() => parseUsageDays(bad)).toThrow()
    }
  })
})

describe('the rolling 24 h window (T3-6b)', () => {
  it('runs the CLI with --hours 24', () => {
    expect(usageHistoryArgs('24h')).toEqual(['usage', 'history', '--hours', '24', '--json'])
  })

  it('accepts 24h besides the day windows, and nothing else', () => {
    expect(parseUsageWindow('24h')).toBe('24h')
    for (const d of [7, 30, 90] as const) expect(parseUsageWindow(d)).toBe(d)
    for (const bad of ['24', 24, '24H', '24h; rm -rf /', 'day', '', null, undefined, 1, '7']) {
      expect(() => parseUsageWindow(bad)).toThrow()
    }
  })
})

describe('decodeUsageHistory (the CLI output is checked, never trusted)', () => {
  it('reads the scan', () => {
    const s = decodeUsageHistory(JSON.stringify(SCAN))
    expect(s).toEqual({ ...SCAN, skipped_files: 0 })
  })

  it('counts skipped files and keeps only well-formed rows', () => {
    const bad = [
      { ...ROW, in_tokens: '12' }, { ...ROW, day: 5 }, { ...ROW, cost_known: 'yes' }, null, 'row',
      { ...ROW, replies: -1 }, { ...ROW, out_tokens: Number.NaN }, { ...ROW, model: undefined },
    ]
    const s = decodeUsageHistory(JSON.stringify({ ...SCAN, rows: [ROW, ...bad], skipped_files: ['/a.jsonl', '/b.jsonl'] }))
    expect(s.rows).toEqual([ROW])
    expect(s.skipped_files).toBe(2)
  })

  it('reads an empty window (rows null)', () => {
    expect(decodeUsageHistory(JSON.stringify({ ...SCAN, rows: null })).rows).toEqual([])
  })

  it('refuses what is not a scan', () => {
    for (const out of ['', 'usage: rysh …', '[]', '{"from":1}', JSON.stringify({ ...SCAN, rows: {} })]) {
      expect(() => decodeUsageHistory(out)).toThrow()
    }
  })
})

describe('CliUsageHistoryRunner', () => {
  const runner = () => new CliUsageHistoryRunner(() => '/app/bin/rysh', () => '/work/project')

  it('runs the bundled binary with an argv array, no shell, stdin closed, and returns the scan', async () => {
    answer(null, JSON.stringify(SCAN))
    const r = await runner().load(30)
    expect(r).toEqual({ version: 1, ok: true, scan: { ...SCAN, skipped_files: 0 } })
    const [bin, args, opts] = state.exec.mock.calls[0]
    expect(bin).toBe('/app/bin/rysh')
    expect(args).toEqual(['usage', 'history', '--days', '30', '--json'])
    expect(opts).toMatchObject({ cwd: '/work/project', windowsHide: true, encoding: 'utf8' })
    expect(opts.shell).toBeFalsy()
    expect(opts.timeout).toBeGreaterThan(0)
  })

  it('runs in the home directory when no workspace is open', async () => {
    answer(null, JSON.stringify(SCAN))
    await new CliUsageHistoryRunner(() => '/app/bin/rysh', () => null).load(7)
    expect(state.exec.mock.calls[0][2].cwd).toBeTruthy()
  })

  it('does not hand the child the session it was started from', async () => {
    const prev = process.env.RYSH_SESSION
    process.env.RYSH_SESSION = 'fake-session-for-tests'
    try {
      answer(null, JSON.stringify(SCAN))
      await runner().load(7)
      expect(state.exec.mock.calls[0][2].env?.RYSH_SESSION).toBeUndefined()
    } finally {
      if (prev === undefined) delete process.env.RYSH_SESSION
      else process.env.RYSH_SESSION = prev
    }
  })

  it('says the binary is missing', async () => {
    answer(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }), '')
    const r = await runner().load(30)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/not found/)
  })

  it('says it timed out', async () => {
    answer(Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' }), '')
    const r = await runner().load(30)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/timed out/)
  })

  it('names an older rysh that has no usage history', async () => {
    answer(Object.assign(new Error('exit 1'), { code: 1 }), '', 'rysh: unknown command "usage"\n')
    const r = await runner().load(30)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/usage history/)
    expect(r.error).toMatch(/unknown command "usage"/)
  })

  it('runs one scan at a time', async () => {
    answer(null, JSON.stringify(SCAN))
    const run = runner()
    const [a, b] = await Promise.all([run.load(30), run.load(7)])
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(false)
    expect(state.exec).toHaveBeenCalledTimes(1)
  })
})

describe('registerUsageHistoryHandlers', () => {
  const URL_ = 'file:///app/renderer/index.html'
  const mainFrame = { url: URL_ }
  const webContents = { mainFrame, on: vi.fn() }
  const win = { isDestroyed: () => false, webContents, on: vi.fn() } as any
  const fake: UsageHistoryRunner = { load: vi.fn(async () => ({ version: 1 as const, ok: true, scan: { ...SCAN, skipped_files: 0 } })) }

  it('answers the main app frame only', async () => {
    registerUsageHistoryHandlers(win, URL_, fake)
    const load = handlers.get('usage-history:load')!
    await expect(load({ sender: webContents, senderFrame: mainFrame }, 30)).resolves.toMatchObject({ ok: true })
    expect(fake.load).toHaveBeenCalledWith(30)
    expect(() => load({ sender: {}, senderFrame: mainFrame }, 30)).toThrow()
    expect(() => load({ sender: webContents, senderFrame: { url: 'https://evil.example/' } }, 30)).toThrow()
    expect(fake.load).toHaveBeenCalledTimes(1)
  })

  it('passes the 24 h window through (T3-6b)', async () => {
    registerUsageHistoryHandlers(win, URL_, fake)
    const load = handlers.get('usage-history:load')!
    await expect(load({ sender: webContents, senderFrame: mainFrame }, '24h')).resolves.toMatchObject({ ok: true })
    expect(fake.load).toHaveBeenLastCalledWith('24h')
  })

  it('refuses a window the CLI does not take', async () => {
    registerUsageHistoryHandlers(win, URL_, fake)
    const load = handlers.get('usage-history:load')!
    await expect(load({ sender: webContents, senderFrame: mainFrame }, '30; touch /tmp/x')).rejects.toThrow()
    expect(fake.load).not.toHaveBeenCalled()
  })

  it('removes its handler when the window closes', () => {
    registerUsageHistoryHandlers(win, URL_, fake)
    const closed = win.on.mock.calls.find((c: any[]) => c[0] === 'closed')[1]
    closed()
    expect(state.remove).toHaveBeenCalledWith('usage-history:load')
  })
})
