import type { FaceTimeAPI } from '../src/types/facetime'
import type { RemoteSetupAPI } from '../src/types/remoteSetup'
import type { UsageHistoryAPI } from '../src/types/usageHistory'
import { contextBridge, ipcRenderer } from 'electron'
import { makeLanApi, type LanAPI } from './lanApi'

/**
 * Preload script — exposes a safe API to the renderer process
 * via contextBridge. The renderer accesses this as `window.electronAPI`.
 */

/** One cookie to import into a web profile's session (see webPane.importCookies). */
export interface ImportCookie {
  name: string
  value: string
  domain: string
  path: string
  expires: number
  httpOnly: boolean
  secure: boolean
  sameSite: string
}

export interface WorkspaceInfo {
  path: string
  name: string
  lastOpened: string
  lastSession?: string
}

export interface ElectronAPI {
  facetime: FaceTimeAPI
  /** LAN-DOOR (design 147): pair with a lan door, dial a learned route by id, frames on numbered channels. */
  lan: LanAPI
  /** G1b: the panes that need the user now (main shows native notifications); onFocus: a notification was clicked. */
  needsYou: {
    update: (panes: { id: string; title: string; reason: string; requestId?: string; kind?: string }[]) => Promise<void>
    onFocus: (cb: (paneId: string) => void) => () => void
    /** DESKTOP-NOTIFY: an Approve/Deny button on a notification (macOS). */
    onDecide?: (cb: (d: { paneId: string; requestId: string; decision: 'yes' | 'no' }) => void) => () => void
  }
  /** Set up remote access (E33): drives the bundled `rysh setup`; credentials go to main once, on hold. */
  remoteSetup: RemoteSetupAPI
  /** E7-ART: the daemon's artifact API, read by main (the packaged window is file://, the daemon has no CORS). */
  artifacts: {
    list: (paneId: string) => Promise<{ ok: true; body: unknown } | { ok: false; error: string }>
    get: (paneId: string, name: string) => Promise<{ ok: true; body: unknown } | { ok: false; error: string }>
  }
  /** Usage history (design 096 H-4): runs the bundled `rysh usage history --json`. */
  usageHistory: UsageHistoryAPI
  /** Opens a meeting's report.md (E-81); the main process accepts only that file. */
  openMeetingReport: (meetingId: string, path: string) => Promise<{ success: boolean; error?: string }>
  // App info
  getPort: () => Promise<number>
  getPlatform: () => Promise<string>
  getSessionName: () => Promise<string>
  getSidecarStatus: () => Promise<{ running: boolean; port: number; sessionName: string }>

  // Reload only the app UI (renderer); the daemon keeps running.
  reloadApp: () => Promise<void>
  // Restart the daemon (picks up a freshly built binary) and reload the app.
  restartDaemon: () => Promise<{ success: boolean; error?: string }>
  // Detach: leave the daemon running and quit the app (state preserved).
  detachSession: () => Promise<{ success: boolean; error?: string }>

  // Voice prompting
  voice: {
    getConfig: () => Promise<{ enabled: boolean; provider: string; hotkey: string; language: string }>
    transcribe: (audio: ArrayBuffer, mimeType: string) => Promise<{ transcript?: string; error?: string }>
  }

  // Shell tab-completion
  completion: {
    get: (opts: { shellPid: number; token: string; isFirstToken: boolean }) => Promise<{ candidates: { value: string; isDir: boolean }[] }>
  }

  // Workspace management
  workspace: {
    getCurrent: () => Promise<{ path: string; name: string } | null>
    getRecent: () => Promise<WorkspaceInfo[]>
    open: () => Promise<void>
    select: (path: string) => Promise<{ success: boolean; error?: string }>
    onChanged: (callback: (info: { path: string; name: string; port: number }) => void) => void
    removeChangedListener: () => void
  }

  // Company Connect (design 037)
  company: {
    /** A rysh://connect link, or a pasted `ry connect …` / install line. */
    connect: (link: string) => Promise<{ success: boolean; error?: string }>
    /** S2.3: choose a .ryshconnect file in main's dialog and claim it. */
    openFile: () => Promise<{ success: boolean; error?: string }>
    onStatus: (callback: (status: { stage: 'claiming' | 'opening' | 'done' | 'error'; message: string }) => void) => () => void
    removeStatusListener: () => void
  }

  // Web pane management
  webPane: {
    create: (paneId: string, url: string, profile: string, bounds?: { x: number; y: number; width: number; height: number }, opts?: { meeting?: boolean; remote?: string }) => Promise<{ success: boolean }>
    destroy: (paneId: string) => Promise<{ success: boolean }>
    detach: (paneId: string) => Promise<{ success: boolean }>
    syncAlive: (keepIds: string[]) => Promise<{ success: boolean }>
    navigate: (paneId: string, url: string) => Promise<{ success: boolean }>
    goBack: (paneId: string) => Promise<{ success: boolean }>
    goForward: (paneId: string) => Promise<{ success: boolean }>
    reload: (paneId: string) => Promise<{ success: boolean }>
    setBounds: (paneId: string, bounds: { x: number; y: number; width: number; height: number }) => Promise<{ success: boolean }>
    toggleDevTools: (paneId: string) => Promise<{ success: boolean }>
    getContent: (paneId: string) => Promise<{ title: string; text: string; url: string } | null>
    captureScreenshot: (paneId: string) => Promise<string | null>
    executeAction: (paneId: string, action: string, params: Record<string, unknown>) => Promise<{ success: boolean; result?: unknown; error?: string; screenshot?: string }>
    clearSession: (paneId: string) => Promise<{ success: boolean }>
    importCookies: (profile: string, cookies: ImportCookie[]) => Promise<{ success: boolean; set?: number; failed?: number }>
    setSuppressed: (on: boolean) => Promise<{ success: boolean }>
    hideAll: () => Promise<{ success: boolean }>
    showAll: () => Promise<{ success: boolean }>
    showOnly: (paneIds: string[]) => Promise<{ success: boolean }>
    setTopMost: (paneId: string) => Promise<{ success: boolean }>
    onStatusUpdate: (callback: (status: {
      paneId: string
      url: string
      title: string
      canGoBack: boolean
      canGoForward: boolean
      loading: boolean
      loadError?: { code: number; description: string; url: string }
    }) => void) => void
    removeStatusListener: () => void
  }
}

const api: ElectronAPI = {
  needsYou: {
    update: (panes) => ipcRenderer.invoke('needs-you:update', panes),
    onFocus: (cb) => {
      const h = (_e: unknown, paneId: unknown) => {
        if (typeof paneId === 'string') cb(paneId)
      }
      ipcRenderer.on('needs-you:focus', h)
      return () => ipcRenderer.removeListener('needs-you:focus', h)
    },
    onDecide: (cb) => {
      const h = (_e: unknown, d: unknown) => {
        const o = d as { paneId?: unknown; requestId?: unknown; decision?: unknown } | null
        if (o && typeof o.paneId === 'string' && typeof o.requestId === 'string' && (o.decision === 'yes' || o.decision === 'no')) {
          cb({ paneId: o.paneId, requestId: o.requestId, decision: o.decision })
        }
      }
      ipcRenderer.on('needs-you:decide', h)
      return () => ipcRenderer.removeListener('needs-you:decide', h)
    },
  },
  lan: makeLanApi(ipcRenderer),
  facetime: {
    doctor: () => ipcRenderer.invoke('facetime-doctor'),
    contacts: (search, offset = 0) => ipcRenderer.invoke('facetime-contacts', search, offset),
    call: (contactID, addressID, expectedValue) => ipcRenderer.invoke('facetime-call', contactID, addressID, expectedValue),
    cancel: () => ipcRenderer.invoke('facetime-cancel'),
  },
  remoteSetup: {
    steps: (channel) => ipcRenderer.invoke('remote-setup:steps', channel),
    hold: (channel, creds) => ipcRenderer.invoke('remote-setup:hold', channel, creds),
    apply: (handle, owner) => ipcRenderer.invoke('remote-setup:apply', handle, owner),
    verify: (channel) => ipcRenderer.invoke('remote-setup:verify', channel),
    bindings: () => ipcRenderer.invoke('remote-setup:bindings'),
    cancel: () => ipcRenderer.invoke('remote-setup:cancel'),
  },
  artifacts: {
    list: (paneId) => ipcRenderer.invoke('artifact:list', paneId),
    get: (paneId, name) => ipcRenderer.invoke('artifact:get', paneId, name),
  },
  usageHistory: {
    load: (days) => ipcRenderer.invoke('usage-history:load', days),
  },
  openMeetingReport: (meetingId, path) => ipcRenderer.invoke('meeting-open-report', meetingId, path),
  // App info
  getPort: () => ipcRenderer.invoke('get-sidecar-port'),
  getPlatform: () => ipcRenderer.invoke('get-platform'),
  getSessionName: () => ipcRenderer.invoke('get-session-name'),
  getSidecarStatus: () => ipcRenderer.invoke('get-sidecar-status'),
  reloadApp: () => ipcRenderer.invoke('reload-app'),
  restartDaemon: () => ipcRenderer.invoke('restart-daemon'),
  detachSession: () => ipcRenderer.invoke('detach-session'),

  // Workspace management
  workspace: {
    getCurrent: () => ipcRenderer.invoke('get-workspace'),
    getRecent: () => ipcRenderer.invoke('get-recent-workspaces'),
    open: () => ipcRenderer.invoke('open-workspace'),
    select: (path) => ipcRenderer.invoke('select-workspace', path),
    onChanged: (callback) => {
      ipcRenderer.on('workspace-changed', (_event, info) => callback(info))
    },
    removeChangedListener: () => {
      ipcRenderer.removeAllListeners('workspace-changed')
    },
  },

  company: {
    connect: (link) => ipcRenderer.invoke('connect-company', link),
    openFile: () => ipcRenderer.invoke('connect-company-file'),
    // Returns its own unsubscribe (N2): two views listen (welcome screen + the toast over a workspace),
    // so neither may remove the other's listener.
    onStatus: (callback) => {
      const handler = (_event: unknown, status: Parameters<typeof callback>[0]) => callback(status)
      ipcRenderer.on('company-connect-status', handler)
      return () => ipcRenderer.removeListener('company-connect-status', handler)
    },
    removeStatusListener: () => {
      ipcRenderer.removeAllListeners('company-connect-status')
    },
  },

  // Voice prompting
  voice: {
    getConfig: () => ipcRenderer.invoke('voice-get-config'),
    transcribe: (audio, mimeType) => ipcRenderer.invoke('voice-transcribe', audio, mimeType),
  },

  // Shell tab-completion
  completion: {
    get: (opts) => ipcRenderer.invoke('completion-get', opts),
  },

  // Web pane management
  webPane: {
    create: (paneId, url, profile, bounds, opts) => ipcRenderer.invoke('web-pane-create', paneId, url, profile, bounds, opts),
    detach: (paneId) => ipcRenderer.invoke('web-pane-detach', paneId),
    syncAlive: (keepIds) => ipcRenderer.invoke('web-pane-sync-alive', keepIds),
    destroy: (paneId) => ipcRenderer.invoke('web-pane-destroy', paneId),
    navigate: (paneId, url) => ipcRenderer.invoke('web-pane-navigate', paneId, url),
    goBack: (paneId) => ipcRenderer.invoke('web-pane-go-back', paneId),
    goForward: (paneId) => ipcRenderer.invoke('web-pane-go-forward', paneId),
    reload: (paneId) => ipcRenderer.invoke('web-pane-reload', paneId),
    setBounds: (paneId, bounds) => ipcRenderer.invoke('web-pane-set-bounds', paneId, bounds),
    toggleDevTools: (paneId) => ipcRenderer.invoke('web-pane-toggle-devtools', paneId),
    getContent: (paneId) => ipcRenderer.invoke('web-pane-get-content', paneId),
    captureScreenshot: (paneId) => ipcRenderer.invoke('web-pane-capture-screenshot', paneId),
    executeAction: (paneId, action, params) => ipcRenderer.invoke('web-pane-execute-action', paneId, action, params),
    clearSession: (paneId) => ipcRenderer.invoke('web-pane-clear-session', paneId),
    importCookies: (profile, cookies) => ipcRenderer.invoke('web-pane-import-cookies', profile, cookies),
    setSuppressed: (on) => ipcRenderer.invoke('web-pane-set-suppressed', on),
    hideAll: () => ipcRenderer.invoke('web-pane-hide-all'),
    showAll: () => ipcRenderer.invoke('web-pane-show-all'),
    showOnly: (paneIds) => ipcRenderer.invoke('web-pane-show-only', paneIds),
    setTopMost: (paneId) => ipcRenderer.invoke('web-pane-set-top-most', paneId),
    onStatusUpdate: (callback) => {
      ipcRenderer.on('web-pane-status', (_event, status) => callback(status))
    },
    removeStatusListener: () => {
      ipcRenderer.removeAllListeners('web-pane-status')
    },
  },
}

// Expose the API to the renderer process
contextBridge.exposeInMainWorld('electronAPI', api)
