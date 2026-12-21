import type { AiProviderId } from '../shared/aiModels'
import type { FileValidationItem } from '../shared/fileSanitizer'
import type { SyncMode, SyncReferenceType } from '../shared/syncModes'

export interface IElectronAPI {
  getPathForFile: (file: File) => string
  file: {
    cleanPath: (raw: string) => string
    validate: (paths: string[], expected?: 'video' | 'subtitle' | 'any') => Promise<FileValidationItem[]>
  }
  dialog: {
    openVideo: () => Promise<string | null>
    openVideos: () => Promise<string[]>
    openSubtitles: () => Promise<string[]>
    openFolder: (title?: string) => Promise<string | null>
    selectFolder: (defaultPath?: string) => Promise<string | null>
    saveSrt: (defaultPath: string) => Promise<string | null>
  }
  batch: {
    scanFolder: (
      folderPath: string,
      options?: { recursive?: boolean }
    ) => Promise<{ videos: string[]; subtitles: string[] }>
  }
  shell: {
    showItemInFolder: (path: string) => Promise<boolean>
    openPath: (path: string) => Promise<boolean>
    openExternal: (url: string) => Promise<boolean>
  }
  settings: {
    load: () => Promise<any>
    save: (settings: any) => Promise<boolean>
  }
  window: {
    setBackgroundMaterial: (material: 'acrylic' | 'mica' | 'none') => Promise<boolean>
  }
  network: {
    checkOnline: () => Promise<boolean>
  }
  notification: {
    show: (title: string, body: string) => Promise<boolean>
  }
  clipboard: {
    readText: () => Promise<string>
    writeText: (text: string) => Promise<void>
  }
  ai: {
    verifyKey: (provider: AiProviderId, apiKey: string) => Promise<{
      valid: boolean
      message: string
      models?: Array<{ id: string; name: string; description?: string }>
    }>
    fetchModels: (provider: AiProviderId, apiKey: string) => Promise<{
      success: boolean
      models: Array<{ id: string; name: string; description?: string }>
      error?: string
    }>
  }
  engine: {
    checkBinaries: () => Promise<{
      ffmpegReady: boolean
      ffsubsyncReady: boolean
      whisperReady: boolean
      ffmpegPath: string | null
      ffsubsyncPath: string | null
      whisperPath: string | null
    }>
    probe: (videoPath: string) => Promise<{
      tracks: Array<{
        index: number
        codec: string
        language: string
        title: string
        channels: number
      }>
      subtitleTracks: Array<{
        index: number
        streamIndex: number
        codec: string
        language: string
        title: string
        isDefault: boolean
        isForced: boolean
        isText: boolean
      }>
      details: {
        fps: number | null
        duration: string
        durationSec: number | null
        resolution: string
        audioCount: number
        subtitleCount: number
      }
    }>
    inspectSubtitle: (subPath: string) => Promise<{
      cueCount: number
      durationMs: number
      fps?: number
      tag?: string
      lines?: number
      span?: string
    } | null>
    recommend: (videoPath: string, subPath: string) => Promise<{
      mode: SyncMode
      title: string
      hint: string
      type: 'warning' | 'success' | 'info'
      recapInfo?: {
        cueCount: number
        startMs?: number
        startTimeStr?: string
        endMs: number
        endTimeStr: string
      } | null
    }>
    startSync: (params: {
      video: string
      sub: string
      out: string
      mode: SyncMode
      trackIndex?: number | null
      subFps?: number | null
      referenceType?: SyncReferenceType
      referenceSubTrackIndex?: number | null
      referenceSubPath?: string | null
      skipIntroRecap?: boolean
    }) => Promise<{ success: boolean; out?: string; cancelled?: boolean; error?: string }>
    cancelSync: () => Promise<boolean>
    onEvent: (callback: (data: any) => void) => () => void
  }
  generator: {
    getAvailableModels: (forceRefresh?: boolean) => Promise<{
      models: Array<{
        id: string
        filename: string
        name: string
        label: string
        sizeBytes: number
        sizeFormatted: string
        description: string
        category: 'recommended' | 'standard' | 'high_accuracy' | 'quantized' | 'english_only' | 'custom'
        isDownloaded: boolean
        localPath: string | null
        speedHint?: string
        isRecommended?: boolean
      }>
      source: 'remote' | 'cached' | 'fallback'
      error?: string
    }>
    checkModel: (quality: string) => Promise<{ exists: boolean; path: string | null }>
    checkWhisper: () => Promise<{ exists: boolean; path: string | null }>
    downloadModel: (quality: string) => Promise<{ success: boolean; path?: string; error?: string }>
    cancelDownload: () => Promise<boolean>
    startGenerate: (params: any) => Promise<{ success: boolean; output?: string; bridgeOutput?: string; message?: string; error?: string }>
    cancelGenerate: (job?: 'translate' | 'generate') => Promise<boolean>
    onDownloadProgress: (callback: (data: {
      percent: number
      downloaded: number
      total: number
      speed: string
    }) => void) => () => void
  }
  extractor: {
    extractSingle: (params: {
      videoPath: string
      track: {
        index: number
        streamIndex: number
        codec: string
        language: string
        title: string
        isDefault: boolean
        isForced: boolean
        isText: boolean
      }
      outputPath?: string
      outputDir?: string
      cleanTags?: boolean
      isTemporary?: boolean
    }) => Promise<{
      success: boolean
      outputPath?: string
      trackIndex: number
      streamIndex: number
      language: string
      title: string
      cuesCount?: number
      durationStr?: string
      error?: string
      cancelled?: boolean
    }>
    extractMultiple: (params: {
      videoPath: string
      tracks: Array<{
        index: number
        streamIndex: number
        codec: string
        language: string
        title: string
        isDefault: boolean
        isForced: boolean
        isText: boolean
      }>
      outputDir?: string
      cleanTags?: boolean
    }) => Promise<{
      success: boolean
      extracted: Array<{
        success: boolean
        outputPath?: string
        trackIndex: number
        streamIndex: number
        language: string
        title: string
        cuesCount?: number
        durationStr?: string
      }>
      failed: Array<{
        trackIndex: number
        streamIndex: number
        language: string
        title: string
        error?: string
      }>
      totalProcessed: number
      cancelled?: boolean
    }>
    cancel: () => Promise<boolean>
    onEvent: (callback: (data: any) => void) => () => void
  }
  updater: {
    check: () => Promise<{
      updateAvailable: boolean
      currentVersion: string
      latestVersion?: string
      releaseName?: string
      releaseNotes?: string
      publishedAt?: string
      downloadUrl?: string
      assetName?: string
      assetSize?: number
      deltaSize?: number
      isDeltaAvailable?: boolean
      releaseUrl?: string
      error?: string
    }>
    downloadAndInstall: (downloadUrl: string) => Promise<{ success: boolean; readyToInstall?: boolean; error?: string }>
    restartAndInstall: () => Promise<boolean>
    cancel: () => Promise<boolean>
    onProgress: (callback: (data: { percent: number; downloaded: number; total: number; speed: string }) => void) => () => void
  }
}

declare global {
  interface Window {
    api: IElectronAPI
  }
}
