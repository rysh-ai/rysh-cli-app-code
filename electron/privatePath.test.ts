// WD-2 (0.2.21): the private-file test on each platform. On macOS/Linux it is the mode mask the app always
// used. On Windows Node reports mode bits that do not reflect the ACL (a normal file reads 0o666), so the mask
// would refuse every file; there the test is "inside this user's profile", whose default ACL is the user,
// SYSTEM and Administrators. Design: out/e12-wd-windows-desktop-design.md (root), decision 4.
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { privateMode, underProfile } from './privatePath'
import { readSecretFile } from './controlSecret'

const WIN = { platform: 'win32' as NodeJS.Platform, home: 'C:\\Users\\ann' }
const MAC = { platform: 'darwin' as NodeJS.Platform, home: '/Users/ann' }

describe('underProfile (Windows paths)', () => {
  it('accepts paths inside the profile, any case, either slash', () => {
    expect(underProfile('C:\\Users\\ann\\AppData\\Roaming\\Rysh\\x', WIN.home)).toBe(true)
    expect(underProfile('c:\\users\\ANN\\Downloads\\a.ryshconnect', WIN.home)).toBe(true)
    expect(underProfile('C:/Users/ann/AppData/Local/Temp/rysh-handover-1/h', WIN.home)).toBe(true)
  })

  it('refuses the profile itself, siblings, parents, other drives, traversal, UNC and device paths', () => {
    expect(underProfile('C:\\Users\\ann', WIN.home)).toBe(false)
    expect(underProfile('C:\\Users\\anna\\x', WIN.home)).toBe(false)
    expect(underProfile('C:\\Users\\Public\\x', WIN.home)).toBe(false)
    expect(underProfile('D:\\Users\\ann\\x', WIN.home)).toBe(false)
    expect(underProfile('C:\\Users\\ann\\..\\bob\\x', WIN.home)).toBe(false)
    expect(underProfile('\\\\server\\share\\Users\\ann\\x', WIN.home)).toBe(false)
    expect(underProfile('\\\\?\\C:\\Users\\ann\\x', WIN.home)).toBe(false)
    expect(underProfile('Users\\ann\\x', WIN.home)).toBe(false)
    expect(underProfile('C:\\Users\\ann\\x', '')).toBe(false)
  })
})

describe('privateMode', () => {
  it('POSIX: the mask decides, the path does not', () => {
    expect(privateMode({ mode: 0o100600 }, '/tmp/x', 0o077, MAC)).toBe(true)
    expect(privateMode({ mode: 0o100640 }, '/Users/ann/x', 0o077, MAC)).toBe(false)
    expect(privateMode({ mode: 0o100644 }, '/tmp/x', 0o022, MAC)).toBe(true)
    expect(privateMode({ mode: 0o100664 }, '/tmp/x', 0o022, MAC)).toBe(false)
  })

  it('Windows: the profile decides, the reported mode does not', () => {
    expect(privateMode({ mode: 0o100666 }, 'C:\\Users\\ann\\AppData\\Roaming\\Rysh\\s', 0o077, WIN)).toBe(true)
    expect(privateMode({ mode: 0o100600 }, 'C:\\ProgramData\\Rysh\\s', 0o077, WIN)).toBe(false)
  })
})

describe('readSecretFile uses it', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('a 0640 secret is still refused on this POSIX host', () => {
    const d = mkdtempSync(join(tmpdir(), 'wd2-')); dirs.push(d)
    const p = join(d, 's')
    writeFileSync(p, 'A'.repeat(43) + '\n')
    chmodSync(p, 0o640)
    expect(readSecretFile(p)).toBeNull()
    chmodSync(p, 0o600)
    expect(readSecretFile(p)).toBe('A'.repeat(43))
  })
})
