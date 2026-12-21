import { app, BrowserWindow, dialog, ipcMain, Notification, powerMonitor, safeStorage, shell, session } from 'electron'
import { join, basename } from 'path'
import { is } from '@electron-toolkit/utils'
import { SidecarManager, resolveSidecarBinaryPath } from './sidecar'
import { loginEnvOnce } from './loginEnv'
import { installControlSecretHeader } from './controlSecret'
import { installLanPinVerify, LanPins } from './lanPin'
import { LanDoor } from './lanDoor'
import { LAN_LEAVE, lanTrusted, registerLanBridge } from './lanBridge'
import { REMOTE_ACTION_REFUSED, RemoteSessions, remoteTitle, type RemoteAction } from './remoteSession'
import { lanUpgrade } from './lanWs'
import { installSubframeBelt } from './artifactBelt'
import { registerArtifactHandlers } from './artifactFetch'
import { registerFaceTimeHandlers } from './facetime'
import { registerNeedsYouNotify } from './needsYouNotify'
import { externalLinkAllowed } from './externalLink'
import { CliRemoteSetupRunner, registerRemoteSetupHandlers } from './remoteSetup'
import { CliUsageHistoryRunner, registerUsageHistoryHandlers } from './usageHistory'
import { registerMeetingReportHandler } from './meetingReport'
import { pathToFileURL } from 'node:url'
import { WebPaneManager } from './webPaneManager'
import { registerIpcHandlers } from './ipc'
import { NativeMenuManager } from './menuManager'
import { WindowStateManager } from './windowState'
import { AutoUpdateManager } from './autoUpdate'
import { WorkspaceManager } from './workspaceManager'
import { pickSession, promptForSessionName } from './sessionPicker'
import { findSession, listSessions } from './sessionStore'
import {
  allocateInstance,
  releaseInstance,
  spawnNewInstance,
  focusSiblingInstance,
  isPrimaryAlive,
  linkInboxDir,
} from './instanceManager'
import { planLinkLaunch, readLinkInbox, writeLinkInbox } from './linkLaunch'
import { checkConnectResult, confirmConnectServer, connectLinksInArgv, parseConnectLink, runConnect, type ConnectTarget } from './companyConnect'
import { claimConnectFile, connectFileDirs, findConnectFileAsync, isFirstLaunchForPickup, markPickupDone, pickUpConnectFile, type ConnectFileOutcome } from './connectFile'
import { openSandboxDesktop, sandboxDesktopLinksInArgv, sandboxesEnabled } from './sandboxDesktop'
import { isSandboxDesktopLinkArg } from '../src/utils/sandboxDesktopLink'
import { defaultWorkspacePath, ensureDefaultWorkspace, planBoot } from './defaultWorkspace'
import { updaterAllowed } from './updateLocation'

let mainWindow: BrowserWindow | null = null

// Cross-instance window switching (⌘` / Ctrl+`): a sibling instance asks us to come to
// the foreground by sending SIGUSR2. We handle it by raising our own window —
// app.focus({steal:true}) makes us the active app without needing any
// Accessibility/Automation permission. Registered BEFORE allocateInstance
// publishes our pid (presence file) so a sibling can't deliver SIGUSR2 — whose
// POSIX default action is to terminate the process — before we're listening.
process.on('SIGUSR2', () => {
  const win = mainWindow
  if (win) {
    if (win.isMinimized()) win.restore()
    // showInactive, not show: win.show() on a hidden window poisons macOS
    // activation (web-pane navigations then steal focus from other apps —
    // see the ready-to-show comment). app.focus({steal:true}) below provides
    // the actual app activation this handler needs.
    if (!win.isVisible()) win.showInactive()
    win.focus()
  }
  if (app.isReady()) app.focus({ steal: true })
})

// Decide which instance this process is BEFORE anything touches userData. For a
// secondary instance this switches to a per-slot Electron profile, so all the
// managers below (window state, recents, daemon registry) land in the right
// place. The primary (slot 0) is unchanged from the legacy single-instance app.
// CD4 + S2.3: off macOS a clicked rysh:// link starts a new process; while the primary runs, hand the link to
// it (a private inbox it drains) and exit before taking a slot, so a link never starts a second app. Any
// failure to forward = this launch is the app. (macOS hands links to the running app through open-url.)
// rr-order-154 C8: with RYSH_EXPERIMENTAL_SANDBOXES=1, sandbox desktop links follow the same rule.
const sandboxLinkLaunch = sandboxesEnabled(process.env)
const linkPlan = planLinkLaunch({ argv: process.argv, platform: process.platform, primaryAlive: process.platform !== 'darwin' && isPrimaryAlive(), sandboxLinks: sandboxLinkLaunch })
if (linkPlan.kind === 'forward' && writeLinkInbox(linkInboxDir(), linkPlan.links) === linkPlan.links.length) {
  process.exit(0)
}
const instance = allocateInstance()

let sidecarManager: SidecarManager | null = null
let webPaneManager: WebPaneManager | null = null
let menuManager: NativeMenuManager | null = null
let windowStateManager: WindowStateManager | null = null
let autoUpdateManager: AutoUpdateManager | null = null
let workspaceManager: WorkspaceManager | null = null
// Guards restartDaemon() so a double-click / repeated shortcut can't overlap two
// stop→start cycles on the same session (which would race two daemons on one
// NATS server — the exact failure killStaleSidecars exists to prevent).
let restartingDaemon = false
// DESKTOP-REMOTE c4 (design 147; security-lead-rysh-code 17094): the remote session each app window shows, from the
// lan bridge (lan:active, door record only). Restart, Detach and company connect act on THIS Mac's daemon, so they
// check it first; the window title says which machine is driven.
const remoteSessions = new RemoteSessions()
let lanBridge: { closeAll(): void } | null = null
// L-5: retitle the window whose remote session changed (back to its own title on null).
remoteSessions.onChange((windowId, route) => {
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.id === windowId)
  if (!win) return
  const own = instance.label ? `Rysh — ${instance.label}` : win.webContents.getTitle()
  win.setTitle(remoteTitle(instance.label, route) ?? own)
})

/** L-2 / L-8: the refusal when the main window shows a remote session, else null. */
function refusedOnRemote(action: RemoteAction): { success: false; error: string } | null {
  if (!mainWindow || mainWindow.isDestroyed()) return null
  return remoteSessions.get(mainWindow.webContents.id) ? { success: false, error: REMOTE_ACTION_REFUSED[action] } : null
}

/** L-3 / L-7: leave the remote session the main window shows (back to this Mac). True when there was one. */
function leaveRemote(): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false
  const id = mainWindow.webContents.id
  if (!remoteSessions.get(id)) return false
  remoteSessions.set(id, null)
  mainWindow.webContents.send(LAN_LEAVE)
  return true
}

// Company Connect (design 037). Links can arrive before the window exists —
// macOS fires open-url for a cold launch, Linux passes the URL in argv — so
// they queue here and drain once the app is ready to open a workspace.
const pendingConnectLinks: string[] = connectLinksInArgv(process.argv)
let appReadyForConnect = false
app.on('open-url', (event, url) => {
  event.preventDefault()
  // rr-order-154 C8 (dark): a sandbox desktop link opens the rysh.ai viewer in its own
  // locked-down window; it never reaches the connect queue.
  if (isSandboxDesktopLinkArg(url)) {
    void app.whenReady().then(() => handleSandboxDesktopLink(url))
    return
  }
  pendingConnectLinks.push(url)
  if (appReadyForConnect) void drainConnectLinks()
})
// CD4 + S2.3: the primary drains links forwarded by link launches (see linkLaunch.ts).
if (instance.isPrimary && process.platform !== 'darwin') {
  const pullInbox = (): void => {
    for (const l of readLinkInbox(linkInboxDir(), { sandboxLinks: sandboxLinkLaunch })) {
      if (isSandboxDesktopLinkArg(l)) void app.whenReady().then(() => handleSandboxDesktopLink(l))
      else pendingConnectLinks.push(l)
    }
    if (appReadyForConnect && pendingConnectLinks.length > 0) void drainConnectLinks()
  }
  pullInbox()
  setInterval(pullInbox, 1500).unref()
}

// Linux passes a cold-start link in argv (connectLinksInArgv leaves sandbox links out).
void app.whenReady().then(() => {
  for (const l of sandboxDesktopLinksInArgv(process.argv)) void handleSandboxDesktopLink(l)
})

/** rr-order-154 C8: open a sandbox's desktop; with RYSH_EXPERIMENTAL_SANDBOXES off, nothing happens. */
async function handleSandboxDesktopLink(link: string): Promise<void> {
  if (!sandboxesEnabled(process.env)) return
  const result = await openSandboxDesktop(link, {
    env: process.env,
    BrowserWindow,
    openExternal: (u) => void shell.openExternal(u),
  })
  if (!result.ok) {
    const opts = { type: 'warning' as const, message: 'Could not open the sandbox desktop', detail: result.error }
    void (mainWindow ? dialog.showMessageBox(mainWindow, opts) : dialog.showMessageBox(opts))
  }
}

function sendConnectStatus(stage: 'claiming' | 'opening' | 'done' | 'error', message: string): void {
  mainWindow?.webContents.send('company-connect-status', { stage, message })
}

/**
 * handleConnectLink claims a code through the sidecar and opens the company
 * workspace it wrote. Accepts the deep link or any of the pasted forms
 * parseConnectLink understands. Never throws: the outcome goes to the renderer
 * as a status, and back to the IPC caller as {success, error}.
 */
async function handleConnectLink(link: string): Promise<{ success: boolean; error?: string }> {
  const target = parseConnectLink(link)
  if (!target) {
    const error = 'That is not a connect code. Paste the rysh:// link or the `ry connect …` line from the company page.'
    sendConnectStatus('error', error)
    return { success: false, error }
  }
  return handleConnectTarget(target)
}

/** handleConnectTarget is the claim itself, shared by links and connect files (S2.3). */
async function handleConnectTarget(target: ConnectTarget): Promise<{ success: boolean; error?: string }> {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
  // ledger 157: any page can craft a link; a server other than rysh.ai/letchat.ai needs the user's yes.
  const refused = await confirmConnectServer(target, async (message, detail) => {
    const opts = { type: 'warning' as const, buttons: ['Cancel', 'Connect'], defaultId: 0, cancelId: 0, message, detail }
    const { response } = mainWindow ? await dialog.showMessageBox(mainWindow, opts) : await dialog.showMessageBox(opts)
    return response === 1
  })
  if (refused) {
    sendConnectStatus('error', refused)
    return { success: false, error: refused }
  }
  // DESKTOP-REMOTE c4 C4-1 (security-lead-rysh-code 17100): a link or file from outside the app is the user's act
  // for THIS Mac; leave a remote session before claiming, so the company joins this Mac's daemon in plain view.
  leaveRemote()
  sendConnectStatus('claiming', `Connecting to ${target.server}…`)
  try {
    const result = await runConnect(resolveSidecarBinaryPath(), target)
    const unsafe = checkConnectResult(result, target)
    if (unsafe) {
      sendConnectStatus('error', unsafe)
      return { success: false, error: unsafe }
    }
    sendConnectStatus('opening', `Opening ${result.company.name}…`)
    const opened = await openWorkspace(result.directory, result.session)
    if (!opened.success) {
      sendConnectStatus('error', opened.error || 'Could not open the company workspace')
      return opened
    }
    sendConnectStatus('done', `${result.company.name} is open`)
    return { success: true }
  } catch (err) {
    const error = (err as Error).message || String(err)
    console.error('[main] company connect failed:', error)
    sendConnectStatus('error', error)
    return { success: false, error }
  }
}

/** The one question a connect file asks (S2.3); the server confirm in handleConnectTarget still follows for non-rysh.ai servers. */
async function askConnectFile(message: string, detail: string): Promise<boolean> {
  const opts = { type: 'question' as const, buttons: ['Cancel', 'Connect'], defaultId: 1, cancelId: 0, message, detail }
  const { response } = mainWindow ? await dialog.showMessageBox(mainWindow, opts) : await dialog.showMessageBox(opts)
  return response === 1
}

/** Connect files already answered in this run (claimed, declined, refused or failed): never asked twice. */
const answeredConnectFiles = new Set<string>()

/** Shows what became of a connect file; the claim path reports its own progress and errors. */
function reportConnectFile(out: ConnectFileOutcome): { success: boolean; error?: string } {
  if (out.kind === 'none') return { success: false }
  answeredConnectFiles.add(out.path)
  if (out.kind === 'refused') {
    const error = `Not using ${basename(out.path)}: ${out.reason}.`
    sendConnectStatus('error', error)
    return { success: false, error }
  }
  if (out.kind === 'declined') return { success: false, error: 'Cancelled.' }
  if (out.kind === 'failed') return { success: false, error: out.error }
  return { success: true }
}

/** S2.3: the welcome screen's "Choose connect file…": main opens the dialog and reads the file. */
async function chooseConnectFile(): Promise<{ success: boolean; error?: string }> {
  const opts = {
    title: 'Choose a Rysh connect file',
    properties: ['openFile' as const],
    filters: [{ name: 'Rysh connect file', extensions: ['ryshconnect'] }],
  }
  const picked = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts)
  if (picked.canceled || picked.filePaths.length === 0) return { success: false }
  const out = await claimConnectFile(picked.filePaths[0], {
    now: Date.now(),
    ask: askConnectFile,
    claim: (target) => handleConnectTarget(target),
  })
  return reportConnectFile(out)
}

async function drainConnectLinks(): Promise<void> {
  while (pendingConnectLinks.length > 0) {
    const link = pendingConnectLinks.shift()
    if (link) await handleConnectLink(link)
  }
}

function createWindow(): BrowserWindow {
  // Restore previous window bounds if available
  const savedBounds = windowStateManager?.getBounds()

  const win = new BrowserWindow({
    width: savedBounds?.width ?? 1400,
    height: savedBounds?.height ?? 900,
    x: savedBounds?.x,
    y: savedBounds?.y,
    minWidth: 800,
    minHeight: 500,
    backgroundColor: '#1e1e1e',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 12, y: 8 },
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/preload.mjs'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  })

  // Restore maximized state
  if (savedBounds?.isMaximized) {
    win.maximize()
  }

  // On secondary instances, brand the title so multiple windows are
  // distinguishable. The renderer sets document.title, so re-assert ours
  // whenever it does (preventDefault stops the renderer's title from winning).
  //
  // DESKTOP-REMOTE c4 L-5: on a remote session the title is "<session> on <host>" (remoteTitle), re-asserted the
  // same way; LC-2: a reload, crash or navigation of this window drops its remote record.
  const instanceTitle = instance.label ? `Rysh — ${instance.label}` : null
  if (instanceTitle) win.setTitle(instanceTitle)
  const windowId = win.webContents.id
  win.on('page-title-updated', (e) => {
    const title = remoteTitle(instance.label, remoteSessions.get(windowId)) ?? instanceTitle
    if (!title) return
    e.preventDefault()
    win.setTitle(title)
  })
  remoteSessions.watch(win.webContents)

  // ⌘`/Ctrl+` (and the equivalent ⌘\/Ctrl+\) cycle focus to the NEXT instance,
  // the ⇧ variants to the PREVIOUS — mirroring macOS's own ⌘`-cycles-windows,
  // but across our separate-process instances (which the OS shortcut can't
  // reach). Ctrl+` / Ctrl+\ are the cross-platform bindings (and work on
  // Linux/Windows where ⌘ doesn't exist). Captured here rather than via a menu
  // accelerator because ⌘` is a system shortcut and matching on `code` is layout-
  // and shift-independent (Shift+` emits '~', Shift+\ emits '|'). preventDefault
  // overrides the OS's in-app window cycle (a no-op anyway with one window per
  // instance) and keeps these chords out of the embedded terminal (where they
  // would otherwise send NUL / SIGQUIT (FS) to the PTY).
  win.webContents.on('before-input-event', (event, input) => {
    const exactlyOneMod = (input.meta || input.control) && !(input.meta && input.control)
    if (
      input.type === 'keyDown' &&
      exactlyOneMod &&
      !input.alt &&
      (input.code === 'Backquote' || input.code === 'Backslash')
    ) {
      event.preventDefault()
      focusSiblingInstance(input.shift ? 'prev' : 'next')
    }
  })

  // Track window state changes for persistence
  windowStateManager?.track(win)

  win.on('ready-to-show', () => {
    // NEVER win.show() on a window created hidden (show:false): on macOS that
    // poisons the window's activation state so that EVERY subsequent
    // WebContentsView navigation re-activates the app from the background —
    // any page change in an embedded web pane yanked Rysh above whatever app
    // the user was working in (repro'd on Electron 31 and 41; webPreferences
    // focusOnNavigation:false does NOT cover this path). showInactive()
    // orders the window front without the poisoned path; focus() then makes
    // it key — on a normal launch macOS has already activated the app, so
    // startup behavior is unchanged.
    win.showInactive()
    win.focus()
  })

  // Open external links in the default browser: web links and mail only
  // (externalLink.ts); any other scheme is dropped, never handed to the OS.
  win.webContents.setWindowOpenHandler((details) => {
    if (externalLinkAllowed(details.url)) void shell.openExternal(details.url)
    return { action: 'deny' }
  })

  // Load the renderer
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  const rendererURL = is.dev && process.env['ELECTRON_RENDERER_URL']
    ? process.env['ELECTRON_RENDERER_URL']
    : pathToFileURL(join(__dirname, '../renderer/index.html')).href
  registerFaceTimeHandlers(win, rendererURL, resolveSidecarBinaryPath)
  registerNeedsYouNotify(win, rendererURL, { ipc: ipcMain, Notification, powerMonitor })
  registerRemoteSetupHandlers(win, rendererURL, new CliRemoteSetupRunner(resolveSidecarBinaryPath, () => workspaceManager?.getCurrent()?.path ?? null))
  registerUsageHistoryHandlers(win, rendererURL, new CliUsageHistoryRunner(resolveSidecarBinaryPath, () => workspaceManager?.getCurrent()?.path ?? null))
  registerMeetingReportHandler(win, rendererURL)
  // E7-ART ART-7: artifact reads go through main, which holds the daemon's port and secret.
  registerArtifactHandlers(win, rendererURL, () => {
    const sc = sidecarManager
    return sc ? { port: sc.getPort(), secret: sc.getControlSecret() ?? '' } : null
  })
  return win
}

/**
 * Connect to a session's daemon, preferring to ADOPT a live one over spawning a
 * new one, and cold-starting only when there is nothing to adopt. Returns true
 * if a running daemon was adopted.
 *
 * Adoption matters because it preserves the daemon's full in-memory state —
 * running shells, scrollback, agent state — where a cold start restores only
 * what KV persisted (layout and pane content; live shells are gone).
 *
 * Two ways in, tried in order:
 *
 *  1. The app's private registry, which holds {pid, webPort} for daemons THIS
 *     app spawned and later detached from.
 *  2. The session record on disk, which every daemon maintains regardless of
 *     which front-end started it. This is what makes a command-line session
 *     openable here at all: the app never spawned it, so the registry has
 *     never heard of it, and its daemon may have no web server for the
 *     renderer to reach — ensureWebEndpoint discovers or opens one.
 *
 * Cold-starting is the fallback, but only when there is genuinely no live
 * daemon. A daemon that is ALIVE yet unreachable throws instead: spawning a
 * second daemon for the same session name would put two of them on the same
 * ws.* subjects, which is a worse outcome than a visible failure.
 */
async function adoptOrStart(
  sidecar: SidecarManager,
  sessionName: string,
  dirPath: string
): Promise<boolean> {
  const known = sidecar.getRegistry().findAlive(dirPath, sessionName)
  if (
    known &&
    (await sidecar.adopt(sessionName, dirPath, known.webPort, known.pid, known.origin ?? 'app', known.controlSecret ?? null))
  ) {
    return true
  }

  const found = await sidecar.ensureWebEndpoint(sessionName, dirPath)
  if (found.kind === 'endpoint') {
    if (await sidecar.adopt(sessionName, dirPath, found.port, found.pid, found.origin, found.controlSecret ?? null)) {
      return true
    }
    throw new Error(
      `session "${sessionName}" has a live daemon (pid ${found.pid}) whose web server ` +
        `stopped answering — refusing to start a second daemon for it`
    )
  }
  if (found.kind === 'unreachable') {
    throw new Error(
      `session "${sessionName}" has a live daemon (pid ${found.pid}) this app cannot reach: ` +
        `${found.reason}. Open a web server in it (##rysh web start) or stop it first — ` +
        `starting a second daemon for the same session would collide with the first.`
    )
  }

  sidecar.setWorkingDirectory(dirPath)
  sidecar.setSessionName(sessionName)
  await sidecar.start()
  return false
}

/**
 * Open a workspace by directory path. Validates rysh.config exists,
 * restarts the sidecar with the workspace as CWD, and notifies the renderer.
 */
async function openWorkspace(
  dirPath: string,
  sessionName?: string
): Promise<{ success: boolean; error?: string }> {
  if (!workspaceManager || !sidecarManager || !webPaneManager || !mainWindow) {
    return { success: false, error: 'App not fully initialized' }
  }

  // Validate the directory has a rysh config (rysh.config.yaml).
  if (!workspaceManager.validateWorkspace(dirPath)) {
    return { success: false, error: `No rysh.config.yaml found in ${dirPath}` }
  }

  // `name` is the workspace's display name (folder); `session` is the rysh
  // session to launch — the one the user picked, or the folder name as a
  // fallback when none was chosen.
  const name = basename(dirPath)
  const session = sessionName?.trim() || name
  console.log(`[main] Opening workspace: ${name} (${dirPath}) session=${session}`)

  // Already showing this exact session and it's healthy — nothing to do but
  // make sure the renderer is pointed at it. Avoids stopping (killing) the very
  // daemon we'd want to keep.
  const onThisSession =
    sidecarManager.getWorkingDirectory() === dirPath &&
    sidecarManager.getSessionName() === session &&
    sidecarManager.isRunning()
  if (onThisSession) {
    workspaceManager.setCurrent(dirPath)
    workspaceManager.addRecent(dirPath, session)
    refreshMenus()
    mainWindow.webContents.send('workspace-changed', {
      path: dirPath,
      name,
      port: sidecarManager.getPort(),
    })
    return { success: true }
  }

  try {
    // Let go of the current daemon — we're navigating away from it. One the app
    // spawned is stopped; an adopted command-line daemon keeps running (R18).
    // A deliberately-detached daemon was left via detachSession(), not here.
    await sidecarManager.shutdown()

    // Destroy all web panes
    webPaneManager.destroyAll()

    const adopted = await adoptOrStart(sidecarManager, session, dirPath)
    console.log(
      `[main] ${adopted ? 'Adopted running' : 'Cold-started'} daemon on port ` +
        `${sidecarManager.getPort()} for session ${session}`
    )

    // Update workspace manager state (also records the session so the next
    // launch reopens this exact workspace+session by default).
    workspaceManager.setCurrent(dirPath)
    workspaceManager.addRecent(dirPath, session)

    // Refresh menus to update recent workspaces list
    refreshMenus()

    // Notify the renderer about the workspace change and new port
    mainWindow.webContents.send('workspace-changed', {
      path: dirPath,
      name,
      port: sidecarManager.getPort(),
    })

    return { success: true }
  } catch (err) {
    console.error('[main] Failed to open workspace:', err)
    return { success: false, error: `Failed to start sidecar: ${err}` }
  }
}

/**
 * Resolve which session to open for a workspace ROOT, then open it. Lists the
 * app's sessions for the workspace and asks the user to pick one or create a new
 * (named) session. Cancelling at any step is a no-op. Used by both the
 * Open-Workspace dialog and Recent-Workspace selection.
 */
async function openWorkspaceWithPicker(
  root: string
): Promise<{ success: boolean; error?: string }> {
  if (!mainWindow) return { success: false, error: 'App not fully initialized' }

  const choice = await pickSession(mainWindow, root)
  if (choice.kind === 'cancel') {
    return { success: true } // user backed out — leave the current workspace as-is
  }

  let sessionName: string
  if (choice.kind === 'existing') {
    sessionName = choice.name
  } else {
    // New session — prompt for a name (defaulting to the workspace folder).
    const proposed = await promptForSessionName(mainWindow, basename(root))
    if (!proposed) {
      return { success: true } // cancelled the name prompt
    }
    // Refuse a name already owned by a command-line session: the app cannot open
    // CLI sessions, and reusing the name would only trip the daemon's guard.
    const existing = findSession(root, proposed)
    if (existing && existing.source !== 'app') {
      await dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: 'Name In Use',
        message: `A command-line session named "${proposed}" already exists`,
        detail:
          'Sessions created by the rysh command line cannot be opened from the ' +
          'desktop app. Please choose a different name.',
      })
      return { success: false, error: 'session name belongs to a command-line session' }
    }
    sessionName = proposed
  }

  // L-7: the user chose a workspace of this Mac; leave a remote session first.
  leaveRemote()
  return openWorkspace(root, sessionName)
}

/**
 * Close the currently open workspace. Stops the daemon, tears down its web
 * panes, then restarts a fresh `default` session anchored at the user's home
 * directory. Stops the daemon, tears down its web panes, and returns the app to
 * the empty (welcome) screen — the state a fresh instance boots into. Also
 * FORGETS the launch-default workspace: an explicit close means the next launch
 * starts empty instead of reopening this project. A no-op when no workspace is
 * open.
 *
 * Backs the File ▸ "Close Workspace" menu item (signalled by an empty path).
 */
async function closeWorkspace(): Promise<{ success: boolean; error?: string }> {
  if (!workspaceManager || !sidecarManager || !webPaneManager || !mainWindow) {
    return { success: false, error: 'App not fully initialized' }
  }
  // L-7: closing this Mac's workspace is a choice for this Mac; leave a remote session first.
  leaveRemote()

  // Nothing to close — already on the empty screen.
  if (!workspaceManager.getCurrent()) {
    return { success: true }
  }

  console.log('[main] Closing workspace; returning to the empty screen (no daemon)')

  try {
    // Let go of the daemon (stop it if the app spawned it; R18) and drop its
    // web panes (mirrors openWorkspace).
    await sidecarManager.shutdown()
    webPaneManager.destroyAll()

    // Reset the sidecar's target so a later open starts from a clean slate.
    sidecarManager.clearWorkingDirectory()
    sidecarManager.setSessionName(instance.bootSession)

    // Clear current-workspace state, forget the launch default, refresh menus.
    workspaceManager.clearCurrent()
    workspaceManager.clearLast()
    refreshMenus()

    // Notify the renderer: empty path/name + port 0 signals "no workspace
    // open, no daemon" — it disconnects and shows the welcome screen.
    mainWindow.webContents.send('workspace-changed', { path: '', name: '', port: 0 })

    return { success: true }
  } catch (err) {
    console.error('[main] Failed to close workspace:', err)
    return { success: false, error: `Failed to close workspace: ${err}` }
  }
}

/**
 * Show an open dialog (file or directory) and open the selected workspace.
 * The user may pick a rysh.config.yaml file directly, or a directory containing
 * one (beside a .rysh dir, or inside its .rysh dir). The selection is resolved to
 * the workspace ROOT, which becomes the daemon's cwd.
 */
async function showOpenWorkspaceDialog(): Promise<void> {
  if (!mainWindow || !workspaceManager) return

  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Open Rysh Workspace',
    message: 'Choose a rysh.config.yaml file, or a directory that contains one',
    properties: ['openFile', 'openDirectory'],
    filters: [
      { name: 'Rysh config', extensions: ['yaml', 'yml'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  })

  if (result.canceled || result.filePaths.length === 0) return

  const selected = result.filePaths[0]

  // Resolve the selection (file or directory) to the workspace root.
  const root = workspaceManager.resolveWorkspaceRoot(selected)
  if (!root) {
    await dialog.showMessageBox(mainWindow, {
      type: 'error',
      title: 'Invalid Workspace',
      message: 'Not a rysh workspace',
      detail:
        `The selection is not a rysh workspace:\n${selected}\n\n` +
        `Select a rysh.config.yaml file, or a directory that contains either ` +
        `rysh.config.yaml or .rysh/rysh.config.yaml.`,
    })
    return
  }

  await openWorkspaceWithPicker(root)
}

/**
 * Refresh the application menus with current workspace state.
 */
function refreshMenus(): void {
  if (!menuManager || !workspaceManager) return
  menuManager.refreshMenu({
    recentWorkspaces: workspaceManager.getRecent(),
    hasWorkspace: !!workspaceManager.getCurrent(),
  })
}

/**
 * Reload ONLY the app UI (renderer), leaving the daemon and all of its state
 * (embedded NATS, actors, panes, running shells) untouched. The renderer
 * reconnects to the same daemon on the same port. Use after changing renderer
 * code; for a freshly rebuilt Go daemon use restartDaemon() instead.
 *
 * Backs the View ▸ "Reload App" menu item and the Header ⟳ button.
 */
function reloadApp(): void {
  if (!mainWindow) return
  console.log('[main] Reloading app UI (daemon kept running)')
  // reloadIgnoringCache so a rebuilt renderer bundle isn't served stale.
  mainWindow.webContents.reloadIgnoringCache()
}

/**
 * Restart the daemon against the binary currently on disk, then reload the app.
 *
 * The sidecar is a spawned external process, so a freshly rebuilt
 * `sidecar/rysh-*` binary is NOT picked up until the daemon is restarted
 * (`make build-sidecar-local` rebuilds the binary; this swaps it in). We stop
 * the running daemon, tear down its web panes, then start a new daemon for the
 * SAME session and working directory — SidecarManager keeps both across
 * stop/start, so the workspace state is restored from KV onto a new port.
 * Finally we reload the renderer so it re-fetches the new port (getPort) and
 * loads the latest renderer build.
 *
 * Unlike reloadApp(), this DOES restart the daemon (losing running shells /
 * in-memory PTY state; persisted layout + pane content are restored from KV).
 *
 * Backs the View ▸ "Restart Daemon" menu item and the Header ⏻ button.
 */
async function restartDaemon(): Promise<{ success: boolean; error?: string }> {
  if (!sidecarManager || !webPaneManager || !mainWindow) {
    return { success: false, error: 'App not fully initialized' }
  }
  if (restartingDaemon) {
    return { success: false, error: 'A daemon restart is already in progress' }
  }
  // L-2: on a remote session this would restart THIS Mac's daemon, not the one the user drives.
  const refused = refusedOnRemote('restart')
  if (refused) return refused
  restartingDaemon = true

  const session = sidecarManager.getSessionName()
  console.log(`[main] Restarting daemon for session "${session}" against the on-disk binary`)

  try {
    // Stop the running daemon and drop its web panes (mirrors openWorkspace).
    await sidecarManager.stop()
    webPaneManager.destroyAll()

    // Re-spawn the daemon. start() re-resolves the binary path, so a rebuilt
    // sidecar/rysh-* is loaded; the preserved session name + cwd restore the
    // same workspace from KV.
    await sidecarManager.start()
    console.log(`[main] Daemon restarted on port ${sidecarManager.getPort()} for session ${session}`)

    // Reload the renderer so it reconnects to the new port and loads the latest
    // renderer build. reloadIgnoringCache so a rebuilt bundle isn't served stale.
    mainWindow.webContents.reloadIgnoringCache()

    return { success: true }
  } catch (err) {
    console.error('[main] Failed to restart daemon:', err)
    return { success: false, error: `Failed to restart daemon: ${err}` }
  } finally {
    restartingDaemon = false
  }
}

/**
 * Detach the current session: leave the daemon running (preserving its full
 * in-memory state) and KEEP THE APP OPEN, showing an empty "no active session"
 * state. The daemon's {pid, webPort} stays in the registry, so it can be
 * re-adopted later by opening the same workspace + session in the picker.
 *
 * Distinct from Quit (Cmd+Q), which stops a daemon the app spawned (an adopted
 * command-line daemon is released the same way as here, R18), and from Close Workspace,
 * which reverts to a fresh default session. Backs the File ▸ "Detach Session"
 * menu item and the Header ⏏ button.
 */
function detachSession(): { success: boolean; error?: string } {
  if (!sidecarManager || !webPaneManager || !workspaceManager || !mainWindow) {
    return { success: false, error: 'App not fully initialized' }
  }
  // L-3: on a remote session Detach leaves the remote session only (back to this Mac); this Mac's daemon, workspace
  // and DaemonRegistry are untouched.
  if (leaveRemote()) return { success: true }
  const session = sidecarManager.getSessionName()
  const pid = sidecarManager.detach() // leaves the daemon running, drops our handle
  if (pid <= 0) {
    return { success: false, error: 'No running session to detach' }
  }
  console.log(
    `[main] Detached session "${session}" (daemon pid=${pid} left running); keeping the app open (empty state)`
  )

  // Tear down this session's web panes and clear current-workspace state, but do
  // NOT quit. The daemon stays running so it can be re-adopted later.
  webPaneManager.destroyAll()
  workspaceManager.clearCurrent()
  refreshMenus()

  // Tell the renderer there is no active session: an empty path/name + port 0
  // makes it disconnect from the (now detached) daemon and show the empty state
  // without reconnecting to it.
  mainWindow.webContents.send('workspace-changed', { path: '', name: '', port: 0 })
  return { success: true }
}

// Free this process's instance-slot lock on the way out so the slot can be
// reused. will-quit covers Quit and Detach; the exit hook is a backstop for hard
// teardowns that skip it.
app.on('will-quit', releaseInstance)
process.on('exit', releaseInstance)

// There is deliberately NO single-instance lock: every plain launch allocates
// its own instance slot (allocateInstance) with its own profile, NATS port and
// session namespace, so any number of rysh apps coexist side by side. Slot
// exclusivity is enforced by the per-slot lockfiles instead.

app.whenReady().then(async () => {
  // Present a clean Chrome user-agent to web panes. Electron's default UA
  // carries "Electron/<v>" and "rysh-cli-app/<v>" tokens, which Google (and
  // some other SSO providers) treat as a "disallowed user agent" and refuse to
  // complete OAuth in — e.g. "Sign in with Google" on claude.ai. Stripping the
  // app/Electron tokens (keeping the real Chrome/<v> token) makes the embedded
  // browser look like plain Chrome so sign-in flows succeed. Set before any
  // web-pane webContents (or its popups) is created so all inherit it.
  app.userAgentFallback =
    `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ` +
    `(KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`

  // The user's login shell + PATH for the daemon (loginEnv.ts): started now so
  // it runs while the window comes up; the first daemon start awaits it.
  if (app.isPackaged) void loginEnvOnce()

  // Initialize managers
  windowStateManager = new WindowStateManager()
  sidecarManager = new SidecarManager(instance.id)
  // Anchor this instance's daemons to its own session namespace and (for
  // secondaries) its own embedded-NATS port + JetStream store, set BEFORE the
  // boot adoption below reads getSessionName().
  sidecarManager.setSessionName(instance.bootSession)
  sidecarManager.setNatsPort(instance.natsPort)
  sidecarManager.setNatsDataDir(instance.natsDataDir)
  workspaceManager = new WorkspaceManager()
  // S2.3: read before the boot plan may add the default workspace (first-launch connect file pickup).
  const recentAtStart = workspaceManager.getRecent().length
  // S2.4: on first launch a fresh connect file counts as a pending link, so the company opens straight
  // away instead of after a detour through the default workspace.
  const pickupMarker = join(app.getPath('userData'), 'connect-file-pickup.done')
  const pickupFirstLaunch = instance.isPrimary && isFirstLaunchForPickup(pickupMarker, recentAtStart)

  // Grant microphone (getUserMedia) access to our own renderer for voice
  // prompting, but only to the main window — not to web-pane BrowserViews that
  // load arbitrary external sites. Other permission requests keep the prior
  // (permissive) default so web-pane browsing is unaffected.
  const allowMediaForMain = (
    wc: Electron.WebContents | undefined,
    permission: string
  ): boolean => {
    if (permission === 'media') return !!mainWindow && wc === mainWindow.webContents
    return true
  }
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    callback(allowMediaForMain(wc, permission))
  })
  session.defaultSession.setPermissionCheckHandler((wc, permission) =>
    allowMediaForMain(wc ?? undefined, permission)
  )

  // The daemon's local connection needs its per-launch secret. Main attaches it
  // as a header, only to the main window's requests to that daemon's exact
  // ws/http://127.0.0.1:<port>; the renderer never holds it. Web panes use
  // their own session partitions and never reach this hook. Read per request,
  // so a workspace switch (new daemon, port and secret) needs nothing here.
  installControlSecretHeader(session.defaultSession, () => {
    const w = mainWindow
    const sc = sidecarManager
    if (!w || w.isDestroyed() || !sc) return null
    return { webContentsId: w.webContents.id, port: sc.getPort(), secret: sc.getControlSecret() ?? '' }
  })

  // E7-ART I-3: the app window has no subframes of its own; artifact srcdoc frames must never reach the network or
  // the daemon port (where the header above would carry the control secret). Every request a subframe of the app
  // window makes is cancelled; the window's own requests pass. Read per request, like the target above.
  installSubframeBelt(session.defaultSession, () => {
    const w = mainWindow
    return w && !w.isDestroyed() ? w.webContents.id : null
  })

  // T3-4 LAN (design 119 S2 R-5): a rysh lan door's self-signed certificate is taken only on the SHA-256
  // pinned from a pairing link made on its host; every other host keeps Chromium's own check, and nothing is
  // trusted on first use. Web panes use their own partitions and keep Chromium's check.
  const lanPins = new LanPins(join(app.getPath('userData'), 'lan-pins.json'))
  installLanPinVerify(session.defaultSession, lanPins)

  // LAN-DOOR (design 147): the main-process lan door. The renderer reaches it only through the lan bridge, from the
  // main frame of an app window on the app's own renderer (lanTrusted), and names a learned route id only; the token
  // stays here (safeStorage). Registered once: ipcMain handlers are app-wide, not per window.
  const lanRendererURL = is.dev && process.env['ELECTRON_RENDERER_URL']
    ? process.env['ELECTRON_RENDERER_URL']
    : pathToFileURL(join(__dirname, '../renderer/index.html')).href
  lanBridge = registerLanBridge(
    ipcMain,
    new LanDoor({ file: join(app.getPath('userData'), 'lan-door.json'), pins: lanPins, safeStorage, upgrade: lanUpgrade() }),
    {
      trusted: lanTrusted(lanRendererURL, (wc) => BrowserWindow.fromWebContents(wc as Electron.WebContents)),
      // DESKTOP-REMOTE c3: Forget also closes the route's web panes and clears its partitions.
      onForget: (id) => {
        remoteSessions.forgetRoute(id)
        void webPaneManager?.forgetRemote(id)
      },
      // L-1: the route a window shows, from the door record.
      onActive: (windowId, route) => remoteSessions.set(windowId, route),
    },
  )

  // Create the main window FIRST (DESKTOP-FIRST-RUN, founder 2026-12-19: "the
  // opening was very slow"): the boot below — a first-launch folder scan that
  // macOS may hold on a privacy prompt, then the daemon start and its health
  // wait — used to run before any window existed, so a first launch showed
  // nothing for all of it. The renderer shows "starting" until get-workspace
  // answers, which waits for the boot.
  mainWindow = createWindow()
  let booted: Promise<void> = Promise.resolve()

  // Initialize web pane manager (needs the main window)
  webPaneManager = new WebPaneManager(mainWindow)

  // Register IPC handlers (including workspace handlers)
  registerIpcHandlers(sidecarManager, webPaneManager, workspaceManager, {
    onOpenWorkspace: () => showOpenWorkspaceDialog(),
    onConnectCompany: async (link: string) => refusedOnRemote('company') ?? handleConnectLink(link),
    onConnectCompanyFile: async () => refusedOnRemote('company') ?? chooseConnectFile(),
    onSelectWorkspace: async (path: string) => {
      // An empty path is the "Close Workspace" signal.
      if (!path) return closeWorkspace()
      return openWorkspaceWithPicker(path)
    },
    onReloadApp: () => reloadApp(),
    onRestartDaemon: () => restartDaemon(),
    onDetachSession: () => detachSession(),
    whenBooted: () => booted,
  })

  // Set up native menus with workspace support
  menuManager = new NativeMenuManager(mainWindow, {
    onNewInstance: () => spawnNewInstance(),
    onCycleInstance: (direction) => focusSiblingInstance(direction),
    onOpenWorkspace: () => showOpenWorkspaceDialog(),
    onSelectWorkspace: (path: string) => {
      // An empty path is the "Close Workspace" signal.
      if (!path) {
        void closeWorkspace()
        return
      }
      openWorkspaceWithPicker(path)
    },
    onReloadApp: () => reloadApp(),
    onRestartDaemon: () => {
      void restartDaemon()
    },
    onDetachSession: () => {
      detachSession()
    },
    recentWorkspaces: workspaceManager.getRecent(),
    hasWorkspace: !!workspaceManager.getCurrent(),
  })
  menuManager.setup()

  // The managers as narrowed here; the closure below would see the nullable module lets.
  const wsm = workspaceManager
  const scm = sidecarManager
  const bootOpen = async (): Promise<void> => {
    // S2.4: on first launch a fresh connect file counts as a pending link, so the company opens straight
    // away instead of after a detour through the default workspace. Async: macOS may hold the first
    // listing of ~/Downloads or ~/Desktop on a privacy prompt, which now shows over the window.
    const firstLaunchFile = pickupFirstLaunch
      ? await findConnectFileAsync(connectFileDirs(app.getPath('home')), Date.now())
      : null

    // Boot policy: if THIS instance's profile previously had a workspace open
    // (and it wasn't explicitly closed), reopen it now — same workspace, same
    // session — adopting a daemon a Detach left running when one is alive.
    // Otherwise the instance starts with NO daemon on the welcome screen, with ONE
    // exception (E-90, founder ruling R8): a true first run — no last workspace and
    // no recents, primary instance, no connect link pending — creates and opens
    // the default workspace (~/rysh-workspace, or $RYSH_DEFAULT_WORKSPACE) so a
    // pane works with no CLI and no dialog. planBoot() holds the decision. The
    // window already exists, so the result is sent below (workspace-changed), and
    // get-workspace waits for this boot.
    const lastWs = wsm.getLast()
    const bootPlan = planBoot({
      hasLast: lastWs != null,
      lastValid: lastWs != null && wsm.validateWorkspace(lastWs.path),
      recentCount: wsm.getRecent().length,
      isPrimary: instance.isPrimary,
      pendingConnectLinks: pendingConnectLinks.length + (firstLaunchFile ? 1 : 0),
    })
    if (lastWs && bootPlan.kind === 'reopen-last') {
      try {
        // Session preference: the one recorded with the workspace; else the
        // workspace's most-recently-used app session (legacy entries predate the
        // recording — don't cold-start a brand-new session next to the user's
        // real one); else the folder name for a first-ever open.
        let session = lastWs.lastSession?.trim() || ''
        if (!session) {
          // Any session in the workspace, whichever front-end created it — the
          // app opens command-line sessions too. Still prefer an existing one
          // over inventing a new name: cold-starting "myproject" next to the
          // user's real session is the outcome to avoid.
          session = listSessions(lastWs.path)[0]?.name || basename(lastWs.path)
        }
        const adopted = await adoptOrStart(scm, session, lastWs.path)
        wsm.setCurrent(lastWs.path)
        wsm.addRecent(lastWs.path, session)
        console.log(
          `[main] Reopened last workspace ${lastWs.path} (session "${session}") — ` +
            `${adopted ? 'adopted daemon' : 'cold-started'} on port ${scm.getPort()}`
        )
      } catch (err) {
        console.error('[main] Failed to reopen the last workspace:', err)
        // Fall through to the empty screen; the user can open it manually.
      }
    } else if (bootPlan.kind === 'auto-create-default') {
      const target = defaultWorkspacePath(process.env, app.getPath('home'))
      const ws = ensureDefaultWorkspace(target, (dir) => wsm.validateWorkspace(dir))
      if (ws.kind === 'unusable') {
        console.warn(
          `[main] First run: not using default workspace ${ws.path}: ${ws.reason} — starting on the empty screen (no daemon)`
        )
      } else {
        // The folder name, exactly as an ordinary first open of a folder would.
        const session = basename(ws.path)
        try {
          const adopted = await adoptOrStart(scm, session, ws.path)
          wsm.setCurrent(ws.path)
          wsm.addRecent(ws.path, session)
          console.log(
            `[main] First run: ${ws.kind === 'created' ? 'created' : 'opened existing'} default workspace ` +
              `${ws.path} (session "${session}") — ${adopted ? 'adopted daemon' : 'cold-started'} on port ${scm.getPort()}`
          )
        } catch (err) {
          console.error(`[main] First run: failed to open default workspace ${ws.path} — starting on the empty screen:`, err)
        }
      }
    } else {
      const why = bootPlan.kind === 'welcome' ? ` (${bootPlan.reason})` : ''
      console.log(`[main] No previous workspace — starting on the empty screen (no daemon)${why}`)
    }

    refreshMenus()
    const current = wsm.getCurrent()
    if (current && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('workspace-changed', {
        path: current.path,
        name: current.name,
        port: scm.getPort(),
      })
    }
  }
  booted = bootOpen().catch((err) => {
    console.error('[main] Boot failed — starting on the empty screen:', err)
  })

  // Company Connect (design 037): claim the rysh:// scheme so the dashboard's
  // "Connect the desktop app" button reaches this app, then serve any link
  // that arrived before the window existed. In development the registration
  // must name the electron binary and the app path, or the OS would launch a
  // bare electron.
  try {
    if (app.isPackaged) app.setAsDefaultProtocolClient('rysh')
    else app.setAsDefaultProtocolClient('rysh', process.execPath, [app.getAppPath()])
  } catch (err) {
    console.warn('[main] could not register the rysh:// scheme:', err)
  }
  // Links and the connect file are served once the boot has opened (or not) its workspace, as before.
  void booted.then(() => {
    appReadyForConnect = true
    void drainConnectLinks()
    // S2.3 (plan v4 R4): on first launch the primary picks up a connect file downloaded from the company page
    // in the last 30 minutes (Downloads, then Desktop), asks once, claims it, and deletes it only after a good
    // claim. First launch only: macOS asks the user before an app lists those folders.
    if (pickupFirstLaunch) {
      markPickupDone(pickupMarker)
      void pickUpConnectFile({
        dirs: connectFileDirs(app.getPath('home')),
        now: Date.now(),
        ask: askConnectFile,
        claim: (target) => handleConnectTarget(target),
        skip: answeredConnectFiles,
      }).then(reportConnectFile)
    }
  })

  // Set up auto-updater (production only; never on the unsigned Windows beta, U-3)
  if (updaterAllowed(process.platform, is.dev)) {
    autoUpdateManager = new AutoUpdateManager(mainWindow, app.getPath('logs'))
    autoUpdateManager.checkForUpdates()
  }

  // macOS: re-create window when dock icon is clicked and no windows are open
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow()
      if (webPaneManager) {
        webPaneManager.setWindow(mainWindow)
      }
    }
  })
})

app.on('before-quit', async () => {
  // Persist window state
  windowStateManager?.save()

  // DESKTOP-REMOTE c4 L-4: close every lan channel; nothing from a remote session is signalled.
  if (lanBridge) lanBridge.closeAll()

  // Stop all web panes (UI-side BrowserViews; recreated from the snapshot on
  // reattach). Safe to drop on both Detach and Quit.
  webPaneManager?.destroyAll()

  // Normal Quit (also the path of an update's quitAndInstall and of a
  // relaunch) — stop a daemon the app spawned, dropping its registry record.
  // An adopted command-line daemon is released like a Detach and keeps
  // running (founder ruling R18, E-77). A previously-detached daemon was
  // already let go of (detach() cleared our handle), so this is a no-op for it.
  if (sidecarManager) {
    try {
      await sidecarManager.shutdown()
      console.log('[main] Sidecar shut down')
    } catch (err) {
      console.error('[main] Error stopping sidecar:', err)
    }
  }
})

app.on('window-all-closed', () => {
  // On macOS, keep the app in the dock unless explicitly quit
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
