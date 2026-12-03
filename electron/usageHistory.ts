import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { execFile, type ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { withoutSessionEnv } from './companyConnect'
import type { UsageDays, UsageHistoryReply, UsageWindow } from '../src/types/usageHistory'
import { decodeUsageHistory } from '../src/utils/usageHistoryDecode'

export { decodeUsageHistory }

// Usage history (design 096 H-4, desktop view): the desktop app runs the same
// `rysh usage history --json` the terminal does, with the binary the sidecar
// bundles, and shows its rows. The scan reads this machine's own Claude Code
// and Codex usage files; the app never reads them itself and sends nothing on.

/** What the view needs; the CLI runner below, or a fake in tests. */
export interface UsageHistoryRunner {
  load(span: UsageWindow): Promise<UsageHistoryReply>
}

// A 90-day scan over many transcripts takes seconds; the CLI caps each file.
const TIMEOUT_MS = 120_000
const MAX_BUFFER = 32 * 1024 * 1024

export function usageHistoryArgs(span: UsageWindow): string[] {
  if (span === '24h') return ['usage', 'history', '--hours', '24', '--json']
  return ['usage', 'history', '--days', String(span), '--json']
}

/** The windows the CLI accepts; anything else from the renderer is refused. */
export function parseUsageDays(v: unknown): UsageDays {
  if (v === 7 || v === 30 || v === 90) return v
  throw new Error('days must be 7, 30 or 90')
}

/** A day window or the rolling 24 hours ('24h', T3-6b); anything else is refused. */
export function parseUsageWindow(v: unknown): UsageWindow {
  if (v === '24h') return v
  return parseUsageDays(v)
}

interface ExecResult { error: (Error & { code?: string | number; killed?: boolean; signal?: string }) | null; stdout: string; stderr: string }

export class CliUsageHistoryRunner implements UsageHistoryRunner {
  private active: ChildProcess | undefined
  private busy = false

  constructor(private binary: () => string, private workspace: () => string | null) {}

  async load(span: UsageWindow): Promise<UsageHistoryReply> {
    const fail = (error: string): UsageHistoryReply => ({ version: 1, ok: false, error })
    if (this.busy) return fail('Usage history is already being read; wait for it.')
    this.busy = true
    try {
      const binary = this.binary()
      const res = await this.exec(binary, usageHistoryArgs(parseUsageWindow(span)), this.workspace() ?? homedir())
      if (res.error?.code === 'ENOENT') return fail(`The rysh binary was not found at ${binary}. Reinstall the desktop app.`)
      if (res.error && (res.error.killed || res.error.signal)) {
        return fail(`rysh usage history timed out after ${Math.round(TIMEOUT_MS / 1000)}s.`)
      }
      if (!res.error) {
        try {
          return { version: 1, ok: true, scan: decodeUsageHistory(res.stdout) }
        } catch {
          return fail('Unexpected reply from rysh usage history. Update the desktop app and rysh together.')
        }
      }
      const why = lastLine(res.stderr) || lastLine(res.stdout)
      return fail(`rysh usage history failed (exit ${res.error.code ?? '?'})${why ? `: ${why}` : ''}. An older rysh has no usage history: update the desktop app.`)
    } finally {
      this.busy = false
    }
  }

  private exec(binary: string, args: string[], cwd: string): Promise<ExecResult> {
    return new Promise((resolve) => {
      // Direct executable + argv array: no shell. The child does not inherit
      // the session the app was started from (it reads files, not a daemon).
      const child = execFile(binary, args, {
        cwd, timeout: TIMEOUT_MS, maxBuffer: MAX_BUFFER, encoding: 'utf8', windowsHide: true,
        env: withoutSessionEnv(process.env),
      }, (error, stdout, stderr) => {
        if (this.active === child) this.active = undefined
        resolve({ error: error as ExecResult['error'], stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
      })
      this.active = child
      child.stdin?.on('error', () => { /* Process exit is reported by execFile. */ })
      child.stdin?.end()
    })
  }
}

function lastLine(text: string): string {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? ''
}

const HANDLER = 'usage-history:load'

// Only the main app frame at the known renderer URL may read usage history:
// it names every workspace path on this machine. Web panes, child frames and
// navigated main windows are rejected.
export function registerUsageHistoryHandlers(win: BrowserWindow, rendererURL: string, runner: UsageHistoryRunner): void {
  const expectedURL = new URL(rendererURL).href
  const allowed = (event: IpcMainInvokeEvent) => {
    if (win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame || event.senderFrame?.url !== expectedURL) {
      throw new Error('Usage history is only available in the Rysh desktop window.')
    }
  }
  win.on('closed', () => { ipcMain.removeHandler(HANDLER) })
  // allowed() throws synchronously; a bad window rejects the returned promise.
  ipcMain.handle(HANDLER, (event, days: unknown) => {
    allowed(event)
    return (async () => runner.load(parseUsageWindow(days)))()
  })
}
