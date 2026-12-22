import { app, safeStorage } from 'electron'
import { join } from 'path'
import * as fs from 'fs'

/** settings.json in userData; the AI API key is stored only encrypted with the OS (DPAPI on Windows). */
// Settings file
const settingsDir = app.getPath('userData')
const settingsFile = join(settingsDir, 'settings.json')

// Only these keys may be written from the renderer (settings:save)
const SETTINGS_KEYS = [
  'theme',
  'defaultMode',
  'checkUpdates',
  'autoDownloadUpdates',
  'notificationsEnabled',
  'defaultSubtitleFormat',
  'saveBridgeFile',
  'aiApiKey',
  'aiProvider',
  'aiModel',
  'aiThinkingLevel',
  'aiPrompt',
  'aiPromptsByLang'
] as const

function encryptSecret(plainText: string): string | null {
  if (!plainText || typeof plainText !== 'string') return ''
  try {
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(plainText)
      return encrypted.toString('base64')
    }
    console.warn('[SECURITY] OS DPAPI/keychain encryption unavailable; refusing to persist API key in plaintext.')
  } catch (err) {
    console.error('Failed to encrypt secret with DPAPI:', err)
  }
  return null
}

function decryptSecret(cipherText: string): string {
  if (!cipherText || typeof cipherText !== 'string') return ''
  try {
    if (safeStorage.isEncryptionAvailable()) {
      const buffer = Buffer.from(cipherText, 'base64')
      return safeStorage.decryptString(buffer)
    }
  } catch (err) {
    console.warn('[SECURITY] Failed to decrypt stored secret:', err)
    return ''
  }
  return ''
}

export function loadSettings() {
  try {
    if (fs.existsSync(settingsFile)) {
      const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'))
      const settings = { ...raw }

      // Decrypt encrypted API key if present
      if (settings.aiApiKeyEncrypted) {
        settings.aiApiKey = decryptSecret(settings.aiApiKeyEncrypted)
        delete settings.aiApiKeyEncrypted
      } else if (settings.aiApiKey) {
        // Automatically migrate legacy plain-text key to encrypted format on disk
        saveSettings(settings)
      }

      return settings
    }
  } catch (e) {
    console.error('Failed to load settings:', e)
  }
  return { theme: 'dark', checkUpdates: true, defaultMode: 'Standard', saveBridgeFile: false }
}

export function saveSettings(settings: any) {
  try {
    if (!fs.existsSync(settingsDir)) {
      fs.mkdirSync(settingsDir, { recursive: true })
    }

    let existingOnDisk: any = {}
    if (fs.existsSync(settingsFile)) {
      try {
        existingOnDisk = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'))
      } catch {}
    }

    const incoming: Record<string, unknown> = {}
    if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
      for (const key of SETTINGS_KEYS) {
        if (key in settings) incoming[key] = settings[key]
      }
    }
    const toSave = { ...existingOnDisk, ...incoming }

    // Encrypt sensitive API key using OS DPAPI before writing to disk
    if (toSave.aiApiKey) {
      const encrypted = encryptSecret(toSave.aiApiKey)
      if (encrypted !== null) {
        toSave.aiApiKeyEncrypted = encrypted
      }
    } else if ('aiApiKey' in incoming) {
      // An empty key means the user cleared it: drop the stored copy too, or it comes back on next load
      delete toSave.aiApiKeyEncrypted
    }
    delete toSave.aiApiKey // Never persist plain-text key to disk JSON

    // Write-then-rename so a crash mid-write cannot leave a truncated settings.json
    const tmpFile = `${settingsFile}.tmp`
    fs.writeFileSync(tmpFile, JSON.stringify(toSave, null, 2), 'utf-8')
    fs.renameSync(tmpFile, settingsFile)
    return true
  } catch (e) {
    console.error('Failed to save settings:', e)
    return false
  }
}
