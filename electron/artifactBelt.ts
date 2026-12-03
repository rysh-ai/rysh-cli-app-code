/**
 * E7-ART I-3 (out/e7-art-design.md): the desktop belt under the artifact viewer.
 *
 * The app window loads no subframes of its own; the only frames in it are artifact srcdoc frames
 * (<iframe sandbox="">). On the app window's session, every request a SUBFRAME makes is cancelled: its
 * subresources, its fetches, and its navigations (a clicked link, ART-3). That keeps an artifact off the network
 * and off the daemon's port, where controlSecret.ts attaches the control secret by webContentsId (onBeforeRequest
 * runs before onBeforeSendHeaders, so a cancelled request never gets the header).
 *
 * The decision, for a request of the app window's webContents:
 *   - resourceType 'mainFrame' (the window's own navigation)             -> allow
 *   - resourceType 'subFrame' (any frame navigation inside the window)   -> cancel
 *   - else the requesting frame decides: allow only when it is the window's main frame, i.e. it has no parent
 *     and (when the webContents is given) its frameTreeNodeId is the webContents main frame's. A frame that is
 *     unknown or gone (null/undefined) is cancelled: fail closed.
 * Requests of other webContents (the session picker, devtools) and of no webContents (main-process net) are left
 * alone; web panes use their own partitions and never reach this session's hook.
 *
 * Electron keeps ONE onBeforeRequest listener per session; nothing else installs one on the default session.
 */

export interface BeltFrame {
  parent: unknown
  frameTreeNodeId?: number
}
export interface BeltDetails {
  url: string
  webContentsId?: number
  webContents?: { mainFrame?: BeltFrame | null } | null
  resourceType: string
  frame?: BeltFrame | null
}

/** True when the request must be cancelled (see the header). `appWebContentsId` null = no app window. */
export function shouldCancelRequest(details: BeltDetails, appWebContentsId: number | null): boolean {
  if (appWebContentsId === null || appWebContentsId === undefined) return false
  if (details.webContentsId === undefined || details.webContentsId !== appWebContentsId) return false
  if (details.resourceType === 'mainFrame') return false
  if (details.resourceType === 'subFrame') return true
  const frame = details.frame
  if (!frame) return true
  if (frame.parent !== null) return true
  const main = details.webContents?.mainFrame
  if (main && typeof main.frameTreeNodeId === 'number' && frame.frameTreeNodeId !== main.frameTreeNodeId) return true
  return false
}

interface SessionLike {
  webRequest: {
    onBeforeRequest: (listener: (details: BeltDetails, callback: (response: { cancel?: boolean }) => void) => void) => void
  }
}

/** Install the belt on `ses` (the app window's default session). The window id is read per request. */
export function installSubframeBelt(ses: SessionLike, getAppWebContentsId: () => number | null): void {
  ses.webRequest.onBeforeRequest((details, callback) => {
    let appId: number | null = null
    let cancel: boolean
    try {
      appId = getAppWebContentsId()
      cancel = shouldCancelRequest(details, appId)
    } catch {
      // Fail closed for the app window's requests; leave others as they are.
      let id: number | undefined
      try {
        id = details.webContentsId
      } catch {
        id = undefined
      }
      cancel = appId !== null && id === appId
    }
    callback({ cancel })
  })
}
