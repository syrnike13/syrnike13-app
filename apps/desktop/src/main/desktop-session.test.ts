import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8'),
  },
}))

import {
  clearDesktopSession,
  loadDesktopSession,
  saveDesktopSession,
  type SessionCipher,
} from './desktop-session'

function fakeCipher(): SessionCipher {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) =>
      Buffer.from(
        Array.from(Buffer.from(value, 'utf8'), (byte) => byte ^ 0x5a),
      ),
    decryptString: (value) =>
      Buffer.from(Array.from(value, (byte) => byte ^ 0x5a)).toString('utf8'),
  }
}

describe('desktop session storage', () => {
  it('persists and clears a session in an app-owned file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'syrnike-session-'))
    const filePath = join(dir, 'session.json')

    try {
      const session = {
        _id: 'session-1',
        token: 'token-1',
        user_id: 'user-1',
      }

      await saveDesktopSession(filePath, session)
      await expect(loadDesktopSession(filePath)).resolves.toEqual(session)

      await clearDesktopSession(filePath)
      await expect(loadDesktopSession(filePath)).resolves.toBeNull()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('encrypts the stored session with safeStorage when available', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'syrnike-session-enc-'))
    const filePath = join(dir, 'session.json')
    const cipher = fakeCipher()

    try {
      const session = {
        _id: 'session-2',
        token: 'super-secret-token',
        user_id: 'user-2',
      }

      await saveDesktopSession(filePath, session, cipher)
      const raw = await readFile(filePath, 'utf8')
      expect(raw).not.toContain('super-secret-token')
      expect(raw).toContain('"encoding":"safeStorage"')

      await expect(loadDesktopSession(filePath, cipher)).resolves.toEqual(
        session,
      )
      await expect(loadDesktopSession(filePath, null)).resolves.toBeNull()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('migrates legacy plaintext sessions transparently when reading', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'syrnike-session-legacy-'))
    const filePath = join(dir, 'session.json')
    const cipher = fakeCipher()

    try {
      const session = {
        _id: 'session-legacy',
        token: 'legacy-token',
        user_id: 'user-legacy',
      }
      await writeFile(filePath, JSON.stringify(session), 'utf8')
      await expect(loadDesktopSession(filePath, cipher)).resolves.toEqual(
        session,
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
