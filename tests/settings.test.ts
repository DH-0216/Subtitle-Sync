import { describe, it, expect, vi, afterAll } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import { join } from 'path'

const userData = fs.mkdtempSync(join(os.tmpdir(), 'subsync-settings-'))
// Fake OS encryption: reversible, but never the plain text
vi.mock('electron', () => ({
  app: { getPath: () => userData },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(`enc:${s}`),
    decryptString: (b: Buffer) => b.toString().replace(/^enc:/, '')
  }
}))

const { loadSettings, saveSettings } = await import('../src/main/settings')
const settingsFile = join(userData, 'settings.json')

afterAll(() => fs.rmSync(userData, { recursive: true, force: true }))

describe('settings', () => {
  it('stores the API key only encrypted and loads it back', () => {
    expect(saveSettings({ aiApiKey: 'sk-secret-123', theme: 'dark' })).toBe(true)
    const onDisk = fs.readFileSync(settingsFile, 'utf-8')
    expect(onDisk).not.toContain('sk-secret-123')
    expect(JSON.parse(onDisk).aiApiKey).toBeUndefined()
    expect(loadSettings().aiApiKey).toBe('sk-secret-123')
  })

  it('removes the stored key when the user clears it', () => {
    saveSettings({ aiApiKey: 'sk-secret-123' })
    saveSettings({ aiApiKey: '' })
    expect(JSON.parse(fs.readFileSync(settingsFile, 'utf-8')).aiApiKeyEncrypted).toBeUndefined()
    expect(loadSettings().aiApiKey).toBeFalsy()
  })

  it('moves a legacy plain-text key to encrypted storage on load', () => {
    fs.writeFileSync(settingsFile, JSON.stringify({ aiApiKey: 'sk-legacy' }))
    expect(loadSettings().aiApiKey).toBe('sk-legacy')
    expect(fs.readFileSync(settingsFile, 'utf-8')).not.toContain('sk-legacy')
  })
})
