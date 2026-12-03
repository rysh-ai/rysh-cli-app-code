// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// APP-NAME (sprint 0.2.22; qa CC1-F1 finding): the packaged app's app.name is the
// package name "rysh-cli-app", and the macOS app menu printed it ("About/Hide/Quit
// rysh-cli-app"). app.name also names the userData folder, so the fix labels the
// menu "Rysh" instead of renaming the app.
const built = vi.hoisted(() => ({ template: [] as Electron.MenuItemConstructorOptions[] }))
vi.mock('electron', () => ({
  app: { name: 'rysh-cli-app', getVersion: () => '0.0.0', setAboutPanelOptions: () => {} },
  Menu: {
    buildFromTemplate: (t: Electron.MenuItemConstructorOptions[]) => {
      built.template = t
      return {}
    },
    setApplicationMenu: () => {},
  },
  BrowserWindow: class {},
  Tray: class {},
  nativeImage: {},
  shell: {},
  dialog: {},
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('./sidecar', () => ({ getSidecarVersion: () => 'test' }))

import { NativeMenuManager } from './menuManager'

const realPlatform = process.platform
function setPlatform(p: string): void {
  Object.defineProperty(process, 'platform', { value: p, configurable: true })
}

describe('macOS app menu name', () => {
  beforeEach(() => setPlatform('darwin'))
  afterEach(() => setPlatform(realPlatform))

  function appMenu(): Electron.MenuItemConstructorOptions {
    new NativeMenuManager({} as Electron.BrowserWindow).refreshMenu()
    return built.template[0]
  }

  it('titles the app menu Rysh, not the package name', () => {
    expect(appMenu().label).toBe('Rysh')
  })

  it('labels About, Hide and Quit with Rysh', () => {
    const items = appMenu().submenu as Electron.MenuItemConstructorOptions[]
    const label = (role: string): string | undefined => items.find((i) => i.role === role)?.label
    expect(label('about')).toBe('About Rysh')
    expect(label('hide')).toBe('Hide Rysh')
    expect(label('quit')).toBe('Quit Rysh')
  })

  it('never prints the package name anywhere in the app menu', () => {
    expect(JSON.stringify(appMenu())).not.toContain('rysh-cli-app')
  })
})
