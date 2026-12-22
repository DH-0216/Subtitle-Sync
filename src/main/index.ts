import { app, shell, BrowserWindow, ipcMain, dialog, safeStorage, Menu, MenuItem, clipboard, Notification, net, session } from 'electron'
import { join, basename } from 'path'
import * as fs from 'fs'
import { probeVideoFile, findBinary, getSubtitleSyncDetails } from './media'
import { SyncEngine } from './syncEngine'
import { parseSrt, getUniqueFilePath, detectLeadingRecap, createRecapTrimmedSrt, readSubtitleFile, assToSrtText } from './srtTools'
import { analyzeRecommendation } from './recommender'
import { executeSubtitleGeneration, cancelSubtitleGeneration } from './generatorEngine'
import {
  getWhisperModelPath,
  getWhisperBinary,
  downloadWhisperModel,
  cancelModelDownload,
  getAvailableWhisperModels
} from './services/whisperModelManager'
import {
  isValidGeminiThinkingLevel,
  buildDynamicGeminiChain,
  buildDynamicOpenAiChain,
  AiProviderId,
  getAiProvider
} from '@shared/aiModels'
import {
  extractSingleSubtitleTrack,
  extractMultipleSubtitleTracks,
  cancelExtraction
} from './extractorEngine'
import {
  checkForAppUpdate,
  downloadAndInstallUpdate,
  cancelUpdateDownload,
  restartAndInstallApp
} from './updater'
import { updateGeminiModelCache, fetchGeminiModelList } from './services/geminiTranslator'
import { fetchOpenAiModelIds } from './services/openaiTranslator'
import { APP_VERSION } from '@shared/version'
import { formatUserFriendlyError } from '@shared/errorUtils'
import {
  cleanPathString,
  classifyFileType,
  getFileExtension,
  getFileName,
  isVideoFile,
  isSubtitleFile,
  getUnsupportedFileMessage,
  buildSyncedSubtitlePath,
  SUPPORTED_VIDEO_EXTENSIONS,
  SUPPORTED_SUBTITLE_EXTENSIONS,
  FileValidationItem
} from '@shared/fileSanitizer'
import type { SyncMode, SyncReferenceType } from '@shared/syncModes'

// Main-process errors also go to <userData>/logs/main.log so users can attach it to bug reports
function writeErrorLog(kind: string, err: unknown): void {
  try {
    const logDir = join(app.getPath('userData'), 'logs')
    fs.mkdirSync(logDir, { recursive: true })
    const logFile = join(logDir, 'main.log')
    // Keep the log small: start over once it passes 1 MB
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) {
      fs.renameSync(logFile, join(logDir, 'main.old.log'))
    }
    const detail = err instanceof Error ? err.stack || err.message : String(err)
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] v${APP_VERSION} ${kind}: ${detail}\n`, 'utf-8')
  } catch {
    // Logging must never crash the app
  }
}

// Prevent unhandled errors (e.g. offline network sockets, unexpected stream breaks) from crashing the application
process.on('uncaughtException', (err) => {
  console.error('[MAIN PROCESS] Uncaught exception safely handled:', err)
  writeErrorLog('uncaughtException', err)
})

process.on('unhandledRejection', (reason) => {
  console.warn('[MAIN PROCESS] Unhandled rejection safely handled:', reason)
  writeErrorLog('unhandledRejection', reason)
})

// A second copy would write the same settings and output files: focus the running window instead
const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })
}

let mainWindow: BrowserWindow | null = null
let activeSyncEngine: SyncEngine | null = null
const runningGeneratorJobs = new Set<'generate' | 'translate'>()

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

function loadSettings() {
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

function saveSettings(settings: any) {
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

function createWindow(): void {
  const iconPath = join(__dirname, '../../app_icon.ico')
  const initialSettings = loadSettings()
  const isGlass = initialSettings?.theme === 'glass'

  mainWindow = new BrowserWindow({
    width: 1150,
    height: 840,
    minWidth: 800,
    minHeight: 580,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#00000000',
    backgroundMaterial: isGlass ? 'acrylic' : 'none',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true
    }
  })

  // Set application edit menu for standard keyboard shortcuts (Ctrl+A, Ctrl+C, Ctrl+V, Ctrl+X, Ctrl+Z)
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    }
  ]
  const appMenu = Menu.buildFromTemplate(template)
  Menu.setApplicationMenu(appMenu)

  // Context Menu for right-click on input, textarea, and selectable text
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const contextMenu = new Menu()
    if (params.isEditable) {
      contextMenu.append(new MenuItem({ label: 'Cut', role: 'cut', accelerator: 'CmdOrCtrl+X' }))
      contextMenu.append(new MenuItem({ label: 'Copy', role: 'copy', accelerator: 'CmdOrCtrl+C' }))
      contextMenu.append(new MenuItem({ label: 'Paste', role: 'paste', accelerator: 'CmdOrCtrl+V' }))
      contextMenu.append(new MenuItem({ type: 'separator' }))
      contextMenu.append(new MenuItem({ label: 'Select All', role: 'selectAll', accelerator: 'CmdOrCtrl+A' }))
      contextMenu.popup()
    } else if (params.selectionText && params.selectionText.trim().length > 0) {
      contextMenu.append(new MenuItem({ label: 'Copy', role: 'copy', accelerator: 'CmdOrCtrl+C' }))
      contextMenu.append(new MenuItem({ label: 'Select All', role: 'selectAll', accelerator: 'CmdOrCtrl+A' }))
      contextMenu.popup()
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  const isAllowedExternalUrl = (rawUrl: string): boolean => {
    try {
      const parsed = new URL(rawUrl)
      return parsed.protocol === 'https:' || parsed.protocol === 'http:'
    } catch {
      return false
    }
  }

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isAllowedExternalUrl(details.url)) {
      shell.openExternal(details.url)
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && targetUrl.startsWith(devUrl)) {
      return
    }
    if (targetUrl.startsWith('file://')) {
      return
    }
    event.preventDefault()
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://api.openai.com https://generativelanguage.googleapis.com https://api.github.com; object-src 'none'; base-uri 'self'"
          ]
        }
      })
    })
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return
  if (process.platform === 'win32') {
    app.setAppUserModelId('com.subtitlesync.studio')
  }

  // IPC: Desktop Notifications
  ipcMain.handle('notification:show', (_event, { title, body }: { title: string; body: string }) => {
    try {
      if (Notification.isSupported()) {
        const iconPath = join(__dirname, '../../app_icon.png')
        const notif = new Notification({
          title,
          body,
          icon: fs.existsSync(iconPath) ? iconPath : undefined,
          silent: false
        })
        notif.on('click', () => {
          if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore()
            mainWindow.show()
            mainWindow.focus()
          }
        })
        notif.show()
        return true
      }
    } catch (err) {
      console.error('Failed to show notification:', err)
    }
    return false
  })
  // IPC: File Sanitization & Validation
  ipcMain.handle(
    'file:validate',
    async (_event, payload: { paths: string[]; expected?: 'video' | 'subtitle' | 'any' }): Promise<FileValidationItem[]> => {
      const results: FileValidationItem[] = []
      const { paths, expected = 'any' } = payload || { paths: [] }
      if (!Array.isArray(paths)) return []

      for (const raw of paths) {
        const clean = cleanPathString(raw)
        const fileName = getFileName(clean)
        const extension = getFileExtension(clean)
        const category = classifyFileType(clean)

        if (!clean) {
          results.push({
            rawPath: String(raw || ''),
            cleanPath: '',
            fileName: '',
            extension: '',
            exists: false,
            isFile: false,
            isDirectory: false,
            sizeBytes: 0,
            isEmpty: true,
            category: 'other',
            isValid: false,
            errorMessage: 'Empty or invalid file path'
          })
          continue
        }

        const exists = fs.existsSync(clean)
        if (!exists) {
          results.push({
            rawPath: String(raw),
            cleanPath: clean,
            fileName,
            extension,
            exists: false,
            isFile: false,
            isDirectory: false,
            sizeBytes: 0,
            isEmpty: true,
            category,
            isValid: false,
            errorMessage: `File does not exist: "${fileName}"`
          })
          continue
        }

        let isFile = false
        let isDirectory = false
        let sizeBytes = 0
        let directorySubtitles: string[] | undefined

        try {
          const stat = fs.statSync(clean)
          isFile = stat.isFile()
          isDirectory = stat.isDirectory()
          sizeBytes = stat.size

          if (isDirectory) {
            try {
              const entries = fs.readdirSync(clean)
              directorySubtitles = entries
                .filter((e) => isSubtitleFile(e))
                .map((e) => join(clean, e))
                .filter((p) => {
                  try {
                    return fs.statSync(p).isFile() && fs.statSync(p).size > 0
                  } catch {
                    return false
                  }
                })
            } catch (err) {
              console.warn(`Failed to read directory "${clean}":`, err)
            }
          }
        } catch (e: any) {
          results.push({
            rawPath: String(raw),
            cleanPath: clean,
            fileName,
            extension,
            exists: true,
            isFile: false,
            isDirectory: false,
            sizeBytes: 0,
            isEmpty: true,
            category,
            isValid: false,
            errorMessage: `Cannot access "${fileName}": ${e?.message || 'Access error'}`
          })
          continue
        }

        const isEmpty = isFile && sizeBytes === 0
        let isValid = true
        let errorMessage: string | undefined

        if (isDirectory) {
          if (expected === 'video') {
            isValid = false
            errorMessage = getUnsupportedFileMessage(clean, 'video', { isDirectory: true })
          } else if (expected === 'subtitle' && (!directorySubtitles || directorySubtitles.length === 0)) {
            isValid = false
            errorMessage = getUnsupportedFileMessage(clean, 'subtitle', { isDirectory: true })
          }
        } else if (isEmpty) {
          isValid = false
          errorMessage = getUnsupportedFileMessage(clean, expected === 'subtitle' ? 'subtitle' : 'video', { isEmpty: true })
        } else if (expected === 'video' && !isVideoFile(clean)) {
          isValid = false
          errorMessage = getUnsupportedFileMessage(clean, 'video')
        } else if (expected === 'subtitle' && !isSubtitleFile(clean)) {
          isValid = false
          errorMessage = getUnsupportedFileMessage(clean, 'subtitle')
        }

        results.push({
          rawPath: String(raw),
          cleanPath: clean,
          fileName,
          extension,
          exists: true,
          isFile,
          isDirectory,
          sizeBytes,
          isEmpty,
          category,
          isValid,
          errorMessage,
          directorySubtitles
        })
      }

      return results
    }
  )

  // IPC: File Dialogs
  ipcMain.handle('dialog:openVideo', async () => {
    if (!mainWindow) return null
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Movie / Video',
      properties: ['openFile'],
      filters: [
        { name: 'Video Files', extensions: [...SUPPORTED_VIDEO_EXTENSIONS] },
        { name: 'All Files', extensions: ['*'] }
      ]
    })
    if (res.canceled || !res.filePaths.length) return null
    return cleanPathString(res.filePaths[0])
  })

  ipcMain.handle('dialog:openVideos', async () => {
    if (!mainWindow) return []
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Movies / TV Series Episodes',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Video Files', extensions: [...SUPPORTED_VIDEO_EXTENSIONS] },
        { name: 'All Files', extensions: ['*'] }
      ]
    })
    if (res.canceled || !res.filePaths.length) return []
    return res.filePaths.map(cleanPathString).filter(Boolean)
  })

  ipcMain.handle('dialog:openFolder', async (_event, title?: string) => {
    if (!mainWindow) return null
    const res = await dialog.showOpenDialog(mainWindow, {
      title: title || 'Select Folder (Movie / Series Folder)',
      properties: ['openDirectory']
    })
    if (res.canceled || !res.filePaths.length) return null
    return cleanPathString(res.filePaths[0])
  })

  // IPC: Batch Folder Scanner (videos and subtitles). A dropped folder is scanned 5 levels deep; looking for
  // subtitles next to a video passes recursive=false (folder + one level, e.g. a Subs/ folder) so a video in
  // e.g. Downloads does not walk the whole tree.
  // Async fs so a big folder cannot freeze the app while it is scanned.
  ipcMain.handle('batch:scanFolder', async (_event, rawFolderPath: string, options?: { recursive?: boolean }) => {
    const folderPath = cleanPathString(rawFolderPath)
    if (!folderPath || !fs.existsSync(folderPath)) return { videos: [], subtitles: [] }

    const videos: string[] = []
    const subtitles: string[] = []
    const maxDepth = options?.recursive === false ? 1 : 5

    const scanDir = async (dir: string, depth = 0): Promise<void> => {
      if (depth > maxDepth) return
      try {
        const entries = await fs.promises.readdir(dir, { withFileTypes: true })
        for (const entry of entries) {
          const fullPath = cleanPathString(join(dir, entry.name))
          if (entry.isDirectory()) {
            await scanDir(fullPath, depth + 1)
          } else if (entry.isFile()) {
            const isVideo = isVideoFile(entry.name)
            const isSub = !isVideo && isSubtitleFile(entry.name)
            if (!isVideo && !isSub) continue
            try {
              const stat = await fs.promises.stat(fullPath)
              if (stat.size <= 0) continue
            } catch {
              continue
            }
            if (isVideo) {
              videos.push(fullPath)
            } else {
              subtitles.push(fullPath)
            }
          }
        }
      } catch (err) {
        console.warn(`[BATCH SCAN] Failed to read dir "${dir}":`, err)
      }
    }

    await scanDir(folderPath)
    return { videos, subtitles }
  })

  ipcMain.handle('dialog:openSubtitles', async () => {
    if (!mainWindow) return []
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Out-of-Sync Subtitles',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Subtitle Files', extensions: [...SUPPORTED_SUBTITLE_EXTENSIONS] },
        { name: 'All Files', extensions: ['*'] }
      ]
    })
    if (res.canceled || !res.filePaths.length) return []
    return res.filePaths.map(cleanPathString).filter(Boolean)
  })

  ipcMain.handle('shell:showItemInFolder', async (_event, fullPath: string) => {
    const clean = cleanPathString(fullPath)
    if (clean && fs.existsSync(clean)) {
      try {
        const stat = fs.statSync(clean)
        if (stat.isDirectory()) {
          // Open directly INSIDE the directory
          await shell.openPath(clean)
          return true
        }
        shell.showItemInFolder(clean)
        return true
      } catch {
        shell.showItemInFolder(clean)
        return true
      }
    }
    return false
  })

  ipcMain.handle('shell:openPath', async (_event, targetPath: string) => {
    const clean = cleanPathString(targetPath)
    if (clean && fs.existsSync(clean)) {
      try {
        const stat = fs.statSync(clean)
        const folder = stat.isDirectory() ? clean : join(clean, '..')
        await shell.openPath(folder)
        return true
      } catch {
        return false
      }
    }
    return false
  })

  ipcMain.handle('shell:openExternal', async (_event, url: string) => {
    try {
      const parsed = new URL(url)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        shell.openExternal(url)
        return true
      }
    } catch {}
    return false
  })

  // IPC: Settings
  ipcMain.handle('settings:load', () => loadSettings())
  ipcMain.handle('settings:save', (_event, settings) => saveSettings(settings))

  // IPC: Network Connectivity Check (verifies actual internet reachability beyond navigator.onLine)
  ipcMain.handle('network:checkOnline', async () => {
    const probe = async (url: string): Promise<void> => {
      const res = await net.fetch(url, {
        method: 'HEAD',
        cache: 'no-store',
        signal: AbortSignal.timeout(3000)
      })
      if (!res.ok && res.status !== 204) {
        throw new Error(`HTTP ${res.status}`)
      }
    }
    try {
      await Promise.any([
        probe('https://clients3.google.com/generate_204'),
        probe('https://www.cloudflare.com/cdn-cgi/trace')
      ])
      return true
    } catch {
      return false
    }
  })

  // IPC: Window Material (Acrylic / Mica / None)
  ipcMain.handle('window:setBackgroundMaterial', (_event, material: 'acrylic' | 'mica' | 'none') => {
    if (mainWindow && process.platform === 'win32' && typeof (mainWindow as any).setBackgroundMaterial === 'function') {
      try {
        (mainWindow as any).setBackgroundMaterial(material)
        return true
      } catch {
        return false
      }
    }
    return false
  })

  // IPC: Clipboard
  ipcMain.handle('clipboard:readText', () => clipboard.readText())
  ipcMain.handle('clipboard:writeText', (_event, text: string) => clipboard.writeText(text))

  // Helper types & registry for provider model fetchers
  type ModelFetcher = (
    apiKey: string
  ) => Promise<{ success: boolean; models: Array<{ id: string; name: string; description?: string }>; error?: string }>

  const fetchGeminiModels: ModelFetcher = async (cleanKey) => {
    const res = await fetchGeminiModelList(cleanKey)
    if (!res.ok) {
      return { success: false, models: [], error: res.error }
    }
    const supported = res.models
    const rawIds = supported.map((m: any) => (m.name || '').replace(/^models\//, ''))
    const orderedChain = buildDynamicGeminiChain(rawIds)
    updateGeminiModelCache(cleanKey, orderedChain)

    const rawMap = new Map<string, any>()
    for (const m of supported) {
      const id = (m.name || '').replace(/^models\//, '')
      rawMap.set(id, m)
    }

    const formatted = orderedChain
      .filter((id) => !id.toLowerCase().includes('preview'))
      .map((id) => {
        const m = rawMap.get(id)
        const displayName = m?.displayName || id
        return {
          id,
          name: displayName !== id ? `${displayName} (${id})` : id,
          description: m?.description || ''
        }
      })

    return { success: true, models: formatted }
  }

  const fetchOpenAiModels: ModelFetcher = async (cleanKey) => {
    const res = await fetchOpenAiModelIds(cleanKey)
    if (!res.ok) {
      return { success: false, models: [], error: res.error }
    }
    const orderedChain = buildDynamicOpenAiChain(res.ids)
    const formatted = orderedChain.map((id) => ({
      id,
      name: id,
      description: ''
    }))

    return { success: true, models: formatted }
  }

  /**
   * Extensible Model Fetchers Registry
   * To add a new provider in the future, simply add its fetcher function here.
   */
  const AI_MODEL_FETCHERS: Record<AiProviderId, ModelFetcher> = {
    gemini: fetchGeminiModels,
    openai: fetchOpenAiModels
  }

  // Helper: Fetch available models from AI Provider
  const fetchAvailableModels = async (
    provider: AiProviderId,
    apiKey: string
  ): Promise<{ success: boolean; models: Array<{ id: string; name: string; description?: string }>; error?: string }> => {
    const cleanKey = apiKey.trim()
    if (!cleanKey) {
      return { success: false, models: [], error: 'Please enter an API Key first.' }
    }

    const fetcher = AI_MODEL_FETCHERS[provider]
    if (!fetcher) {
      return { success: false, models: [], error: `Unsupported AI provider: ${provider}` }
    }

    try {
      return await fetcher(cleanKey)
    } catch (err: any) {
      const friendlyErr = formatUserFriendlyError(err)
      return { success: false, models: [], error: friendlyErr }
    }
  }

  // IPC: Verify AI API Key
  ipcMain.handle('ai:verifyKey', async (_event, { provider, apiKey }: { provider: AiProviderId; apiKey: string }) => {
    if (!apiKey || !apiKey.trim()) {
      return { valid: false, message: 'Please enter an API Key first.' }
    }
    const cleanKey = apiKey.trim()
    const result = await fetchAvailableModels(provider, cleanKey)

    if (result.success) {
      const providerMeta = getAiProvider(provider)
      return {
        valid: true,
        message: `${providerMeta.name} API Key is valid and active (${result.models.length} models detected)!`,
        models: result.models
      }
    } else {
      const friendlyErr = formatUserFriendlyError(result.error)
      return {
        valid: false,
        message: friendlyErr,
        models: []
      }
    }
  })

  // IPC: Fetch Available AI Models
  ipcMain.handle('ai:fetchModels', async (_event, { provider, apiKey }: { provider: AiProviderId; apiKey: string }) => {
    return fetchAvailableModels(provider, apiKey)
  })

  // IPC: Check Binaries Status
  ipcMain.handle('engine:checkBinaries', () => {
    const ffmpeg = findBinary('ffmpeg')
    const ffsubsync = findBinary('ffsubsync')
    const whisper = getWhisperBinary()
    return {
      ffmpegReady: Boolean(ffmpeg),
      ffsubsyncReady: Boolean(ffsubsync),
      whisperReady: Boolean(whisper),
      ffmpegPath: ffmpeg,
      ffsubsyncPath: ffsubsync,
      whisperPath: whisper
    }
  })

  // IPC: Probe Video
  ipcMain.handle('engine:probe', async (_event, rawVideoPath: string) => {
    const videoPath = cleanPathString(rawVideoPath)
    return probeVideoFile(videoPath)
  })

  // IPC: Read and count subtitle cues with full media metadata
  ipcMain.handle('subtitles:inspect', async (_event, rawSubPath: string) => {
    try {
      const subPath = cleanPathString(rawSubPath)
      if (!subPath || !fs.existsSync(subPath)) return null
      const stat = fs.statSync(subPath)
      if (!stat.isFile() || stat.size === 0) return null
      const content = assToSrtText(readSubtitleFile(subPath))
      const cues = parseSrt(content)
      const details = getSubtitleSyncDetails(subPath, cues, content)
      return {
        cueCount: cues.length,
        durationMs: cues.length > 0 ? Math.max(...cues.map((c) => c.endMs)) : 0,
        fps: details.fps,
        tag: details.tag,
        lines: details.lines,
        span: details.span
      }
    } catch (e) {
      return null
    }
  })

  // IPC: Recommender
  ipcMain.handle('engine:recommend', async (_event, rawVideoPath: string, rawSubPath: string) => {
    try {
      const videoPath = cleanPathString(rawVideoPath)
      const subPath = cleanPathString(rawSubPath)
      const probeRes = await probeVideoFile(videoPath)
      const content = assToSrtText(readSubtitleFile(subPath))
      const cues = parseSrt(content)
      return analyzeRecommendation(
        probeRes.details,
        cues,
        subPath.split(/[\/\\]/).pop() || '',
        videoPath.split(/[\/\\]/).pop() || '',
        content
      )
    } catch (e) {
      return {
        mode: 'Standard',
        title: '🎬 Ready to synchronize subtitles with reference movie.',
        hint: 'Defaulting to Standard sync.',
        type: 'info'
      }
    }
  })

  // IPC: Start Sync
  ipcMain.handle('engine:startSync', async (event, params: {
    video: string
    sub: string
    mode: SyncMode
    trackIndex?: number | null
    subFps?: number | null
    referenceType?: SyncReferenceType
    referenceSubTrackIndex?: number | null
    referenceSubPath?: string | null
    skipIntroRecap?: boolean
  }) => {
    // Never stop a running sync (e.g. a batch) because another view started one
    if (activeSyncEngine && !activeSyncEngine.isCancelled()) {
      return { success: false, error: 'Another synchronization is already running. Wait for it to finish or cancel it first.' }
    }

    params.video = cleanPathString(params.video)
    params.sub = cleanPathString(params.sub)
    if (params.referenceSubPath) {
      params.referenceSubPath = cleanPathString(params.referenceSubPath)
    }

    const logCb = (line: string) => {
      event.sender.send('sync:event', { type: 'log', message: line, job: 'sync' })
    }
    const statusCb = (status: string) => {
      event.sender.send('sync:event', { type: 'status', message: status, job: 'sync' })
    }
    const progressCb = (percent: number, message?: string) => {
      event.sender.send('sync:event', { type: 'progress', percent, message, job: 'sync' })
    }

    const usingExternalRef = params.referenceType === 'external-sub' && Boolean(params.referenceSubPath)
    if (!usingExternalRef && (!params.video || !fs.existsSync(params.video))) {
      logCb(`[ERROR] Video file does not exist or cannot be accessed: "${params.video}"`)
      statusCb('Failed: Video file not found')
      event.sender.send('sync:event', {
        type: 'done',
        success: false,
        score: null
      })
      return { success: false, error: 'Video file not found' }
    }

    if (!params.sub || !fs.existsSync(params.sub)) {
      logCb(`[ERROR] Subtitle file does not exist or cannot be accessed: "${params.sub}"`)
      statusCb('Failed: Subtitle file not found')
      event.sender.send('sync:event', {
        type: 'done',
        success: false,
        score: null
      })
      return { success: false, error: 'Subtitle file not found' }
    }

    let resolvedRefSubPath: string | null = null
    let tempExtractedRefPath: string | null = null

    if (params.referenceType === 'external-sub') {
      if (!params.referenceSubPath || !fs.existsSync(params.referenceSubPath)) {
        logCb(`[ERROR] Reference subtitle file not found: "${params.referenceSubPath || ''}"`)
        statusCb('Failed: Reference subtitle file not found')
        event.sender.send('sync:event', { type: 'done', success: false, score: null })
        return { success: false, error: 'Reference subtitle file not found' }
      }
      resolvedRefSubPath = params.referenceSubPath
      logCb(`[REFERENCE] Using external reference subtitle: "${resolvedRefSubPath}"`)
    } else if (
      params.referenceType === 'embedded-sub' &&
      params.referenceSubTrackIndex !== undefined &&
      params.referenceSubTrackIndex !== null
    ) {
      statusCb('Extracting embedded reference subtitle track...')
      progressCb(2, 'Extracting embedded reference subtitle track...')
      const probeRes = await probeVideoFile(params.video)
      const track = probeRes.subtitleTracks.find((t) => t.index === params.referenceSubTrackIndex)
      if (!track || !track.isText) {
        logCb(`[ERROR] Embedded subtitle track #${params.referenceSubTrackIndex} not found or not text-based.`)
        statusCb('Failed: Embedded reference subtitle unavailable')
        event.sender.send('sync:event', { type: 'done', success: false, score: null })
        return { success: false, error: 'Embedded reference subtitle track unavailable' }
      }
      const extractRes = await extractSingleSubtitleTrack(
        { videoPath: params.video, track, cleanTags: true, isTemporary: true },
        logCb
      )
      if (!extractRes.success || !extractRes.outputPath || !fs.existsSync(extractRes.outputPath)) {
        logCb(`[ERROR] Failed to extract embedded reference subtitle: ${extractRes.error || 'Unknown error'}`)
        statusCb('Failed: Could not extract reference subtitle')
        event.sender.send('sync:event', { type: 'done', success: false, score: null })
        return { success: false, error: extractRes.error || 'Failed to extract reference subtitle' }
      }
      tempExtractedRefPath = extractRes.outputPath
      resolvedRefSubPath = extractRes.outputPath
      logCb(`[REFERENCE] Extracted embedded subtitle track #${track.index} (${track.language}) for .srt -> .srt alignment.`)
    }

    let tempTrimmedSubPath: string | null = null

    let effectiveSubPath = params.sub
    if (params.skipIntroRecap && params.sub.toLowerCase().endsWith('.srt')) {
      try {
        const rawSub = readSubtitleFile(params.sub)
        const detectedRecap = detectLeadingRecap(parseSrt(rawSub))
        if (detectedRecap) {
          const candidateTrimmed = join(app.getPath('temp'), `subsync_norecap_${Date.now()}.srt`)
          if (createRecapTrimmedSrt(params.sub, candidateTrimmed, detectedRecap.cueCount)) {
            tempTrimmedSubPath = candidateTrimmed
            effectiveSubPath = candidateTrimmed
            logCb(`[RECAP] Skipped leading intro recap (Cues 1-${detectedRecap.cueCount}, ends ${detectedRecap.endTimeStr}) per user option.`)
          }
        }
      } catch {}
    }

    // Auto-increment (1), (2), etc. if output file already exists
    const finalOutPath = getUniqueFilePath(
      buildSyncedSubtitlePath(
        params.sub,
        params.mode,
        Boolean(tempTrimmedSubPath),
        params.referenceType
      )
    )
    const currentEngine = new SyncEngine(logCb, statusCb, progressCb)
    activeSyncEngine = currentEngine
    const engineParams = {
      ...params,
      out: finalOutPath,
      sub: effectiveSubPath,
      referenceSubPath: resolvedRefSubPath
    }

    try {
      let result: { success: boolean; score: number | null }
      if (params.mode === 'Smart') {
        result = await currentEngine.runSmart(engineParams)
      } else if (params.mode === 'Split sync') {
        result = await currentEngine.runSplit(engineParams)
      } else {
        result = await currentEngine.runStandard(engineParams)
      }

      if (currentEngine.isCancelled() || (activeSyncEngine && activeSyncEngine.isCancelled())) {
        if (finalOutPath && fs.existsSync(finalOutPath)) {
          try {
            fs.unlinkSync(finalOutPath)
          } catch (e) {}
        }
        if (activeSyncEngine === currentEngine) {
          activeSyncEngine = null
        }
        return { success: false, cancelled: true }
      }

      const isOutValid = Boolean(
        result.success &&
        finalOutPath &&
        fs.existsSync(finalOutPath) &&
        fs.statSync(finalOutPath).size > 0
      )

      if (isOutValid) {
        event.sender.send('sync:event', {
          type: 'done',
          success: true,
          score: result.score,
          output: finalOutPath
        })
        if (activeSyncEngine === currentEngine) {
          activeSyncEngine = null
        }
        return { success: true, out: finalOutPath }
      } else {
        if (finalOutPath && fs.existsSync(finalOutPath) && fs.statSync(finalOutPath).size === 0) {
          try {
            fs.unlinkSync(finalOutPath)
          } catch (e) {}
        }
        event.sender.send('sync:event', {
          type: 'done',
          success: false,
          score: null
        })
        if (activeSyncEngine === currentEngine) {
          activeSyncEngine = null
        }
        return {
          success: false,
          error: 'Output subtitle file was not generated or contains no valid subtitle cues.'
        }
      }
    } catch (e: any) {
      event.sender.send('sync:event', { type: 'error', message: e.message })
      if (activeSyncEngine === currentEngine) {
        activeSyncEngine = null
      }
      return { success: false }
    } finally {
      if (tempExtractedRefPath && fs.existsSync(tempExtractedRefPath)) {
        try {
          fs.unlinkSync(tempExtractedRefPath)
        } catch (e) {}
      }
      if (tempTrimmedSubPath && fs.existsSync(tempTrimmedSubPath)) {
        try {
          fs.unlinkSync(tempTrimmedSubPath)
        } catch (e) {}
      }
    }
  })

  // IPC: Cancel Sync
  ipcMain.handle('engine:cancelSync', () => {
    if (activeSyncEngine) {
      activeSyncEngine.cancel()
      return true
    }
    return false
  })

  // IPC: Generator Handlers
  ipcMain.handle('generator:getAvailableModels', (_event, forceRefresh?: boolean) => {
    return getAvailableWhisperModels(forceRefresh)
  })

  ipcMain.handle('generator:checkModel', (_event, quality: string) => {
    const path = getWhisperModelPath(quality)
    return { exists: Boolean(path), path }
  })

  ipcMain.handle('generator:checkWhisper', () => {
    const path = getWhisperBinary()
    return { exists: Boolean(path), path }
  })

  ipcMain.handle('generator:downloadModel', async (event, quality: string) => {
    try {
      const savedPath = await downloadWhisperModel(quality, (progressData) => {
        event.sender.send('generator:downloadProgress', progressData)
      })
      return { success: true, path: savedPath }
    } catch (e: any) {
      return { success: false, error: e.message }
    }
  })

  ipcMain.handle('generator:cancelDownload', () => {
    cancelModelDownload()
    return true
  })

  ipcMain.handle('generator:startGenerate', async (event, params) => {
    if (params) {
      if (params.video) params.video = cleanPathString(params.video)
      if (params.sourceSubPath) params.sourceSubPath = cleanPathString(params.sourceSubPath)
      if (params.saveBridgeFile === undefined || params.aiThinkingLevel === undefined) {
        const diskSettings = loadSettings()
        if (params.saveBridgeFile === undefined) {
          params.saveBridgeFile = Boolean(diskSettings?.saveBridgeFile)
        }
        if (params.aiThinkingLevel === undefined && isValidGeminiThinkingLevel(diskSettings?.aiThinkingLevel)) {
          params.aiThinkingLevel = diskSettings.aiThinkingLevel
        }
      }
    }
    const job = (params?.sourceType === 'subtitle' || (!params?.video && params?.sourceSubPath)) ? 'translate' : 'generate'
    // The generator keeps one cancel flag and temp-file list per job kind: a second run of the same kind would reset the first
    if (runningGeneratorJobs.has(job)) {
      const what = job === 'translate' ? 'translation' : 'subtitle generation'
      return { success: false, message: `Another ${what} is already running. Wait for it to finish or cancel it first.` }
    }
    runningGeneratorJobs.add(job)
    try {
      const result = await executeSubtitleGeneration(params, (data) => {
        event.sender.send('sync:event', { ...data, job })
      })
      return result
    } catch (e: any) {
      return { success: false, message: e.message }
    } finally {
      runningGeneratorJobs.delete(job)
    }
  })

  ipcMain.handle('generator:cancelGenerate', (_event, job?: 'translate' | 'generate') => {
    cancelSubtitleGeneration(job)
    return true
  })

  // IPC: Extractor Handlers
  ipcMain.handle('extractor:extractSingle', async (event, params) => {
    if (params) {
      if (params.videoPath) params.videoPath = cleanPathString(params.videoPath)
      if (params.outputPath) params.outputPath = cleanPathString(params.outputPath)
      if (params.outputDir) params.outputDir = cleanPathString(params.outputDir)
    }
    const logCb = (line: string) => {
      event.sender.send('extractor:event', { type: 'log', message: line })
    }
    return extractSingleSubtitleTrack(params, logCb)
  })

  ipcMain.handle('extractor:extractMultiple', async (event, params) => {
    if (params) {
      if (params.videoPath) params.videoPath = cleanPathString(params.videoPath)
      if (params.outputDir) params.outputDir = cleanPathString(params.outputDir)
    }
    const progressCb = (data: { percent: number; message: string; currentTrack?: string }) => {
      event.sender.send('extractor:event', { type: 'progress', ...data })
    }
    const logCb = (line: string) => {
      event.sender.send('extractor:event', { type: 'log', message: line })
    }
    return extractMultipleSubtitleTracks(params, progressCb, logCb)
  })

  ipcMain.handle('extractor:cancel', () => {
    cancelExtraction()
    return true
  })

  ipcMain.handle('dialog:selectFolder', async (_event, defaultPath?: string) => {
    if (!mainWindow) return null
    const cleanDefault = defaultPath ? cleanPathString(defaultPath) : undefined
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Destination Folder for Extracted Subtitles',
      defaultPath: cleanDefault && fs.existsSync(cleanDefault) ? cleanDefault : undefined,
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths.length) return null
    const clean = cleanPathString(res.filePaths[0])
    return clean && fs.existsSync(clean) ? clean : null
  })

  ipcMain.handle('dialog:saveSrt', async (_event, defaultPath: string) => {
    if (!mainWindow) return null
    const cleanDefault = cleanPathString(defaultPath)
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Save Extracted Subtitle As',
      defaultPath: cleanDefault,
      filters: [{ name: 'SubRip Subtitle (*.srt)', extensions: ['srt'] }]
    })
    if (res.canceled || !res.filePath) return null
    let clean = cleanPathString(res.filePath)
    if (clean && !clean.toLowerCase().endsWith('.srt')) {
      clean += '.srt'
    }
    return clean || null
  })

  // IPC: In-App Auto-Updater Handlers
  ipcMain.handle('updater:check', async () => {
    try {
      return await checkForAppUpdate()
    } catch (e: any) {
      console.warn('[UPDATER] Handled check error:', e?.message || e)
      return {
        updateAvailable: false,
        currentVersion: APP_VERSION.replace(/^v/i, ''),
        error: e?.message || 'Could not connect to update server'
      }
    }
  })

  ipcMain.handle('updater:downloadAndInstall', async (event, { downloadUrl }: { downloadUrl: string }) => {
    try {
      const res = await downloadAndInstallUpdate(downloadUrl, (progress) => {
        event.sender.send('updater:progress', progress)
      })
      return res
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to download update' }
    }
  })

  ipcMain.handle('updater:cancel', () => {
    return cancelUpdateDownload()
  })

  ipcMain.handle('updater:restartAndInstall', () => {
    restartAndInstallApp()
    return true
  })

  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
