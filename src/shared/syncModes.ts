/**
 * Centralized synchronization mode & reference source definitions shared across
 * Main Process, Preload, and Renderer.
 */

export type SyncMode = 'Standard' | 'Smart' | 'Split sync'
export type BatchSyncModeOption = 'Best Match' | SyncMode
export type SyncReferenceType = 'audio' | 'embedded-sub' | 'external-sub'

export interface SyncModeMeta {
  id: SyncMode
  title: string
  slug: string
  desc: string
  batchLabel: string
}

export const SYNC_MODE_META: readonly SyncModeMeta[] = [
  {
    id: 'Standard',
    title: 'Standard',
    slug: 'standard',
    desc: 'Fast 1-pass alignment. Best for fixed time shift.',
    batchLabel: 'Standard'
  },
  {
    id: 'Smart',
    title: 'Smart',
    slug: 'smart',
    desc: '4-pass scoring algorithm. Fixes speed & fps drift.',
    batchLabel: 'Smart'
  },
  {
    id: 'Split sync',
    title: 'Split sync',
    slug: 'splitsync',
    desc: 'Piecewise alignment for different cuts & TV ads.',
    batchLabel: 'Split Sync'
  }
] as const

export const BATCH_SYNC_MODES: readonly { id: BatchSyncModeOption; label: string }[] = [
  { id: 'Best Match', label: '✨ Best Match' },
  ...SYNC_MODE_META.map((m) => ({ id: m.id, label: m.batchLabel }))
]

/**
 * Returns the lowercase filename slug for a sync mode (`standard`, `smart`, `splitsync`).
 */
export function getSyncModeSlug(mode: SyncMode): string {
  return SYNC_MODE_META.find((m) => m.id === mode)?.slug ?? 'standard'
}

/**
 * Returns the short filename slug for a sync reference source (`aud`, `embd`, `ref`).
 */
export function getSyncReferenceSlug(referenceType?: SyncReferenceType): string {
  if (referenceType === 'embedded-sub') return 'embd'
  if (referenceType === 'external-sub') return 'ref'
  return 'aud'
}

/**
 * Builds the output file path for a synchronized subtitle:
 * e.g. `Movie.standard.aud.synced.srt`, `Movie.splitsync.embd.synced.srt`,
 * or `Movie.splitsync.aud.no-recap.synced.srt` when an intro recap was removed.
 */
export function buildSyncedSubtitlePath(
  subPath: string,
  mode: SyncMode,
  recapRemoved = false,
  referenceType: SyncReferenceType = 'audio'
): string {
  const modeSlug = getSyncModeSlug(mode)
  const refSlug = getSyncReferenceSlug(referenceType)
  const parts = [modeSlug, refSlug]
  if (recapRemoved) parts.push('no-recap')
  parts.push('synced')
  const tag = parts.join('.')

  const lastSep = Math.max(subPath.lastIndexOf('/'), subPath.lastIndexOf('\\'))
  const lastDot = subPath.lastIndexOf('.')
  if (lastDot > lastSep && lastDot !== subPath.length - 1) {
    const stem = subPath.substring(0, lastDot)
    // Split sync rebuilds the file as SRT and Smart copies a pass_N.srt result, so both always output .srt
    const ext = mode === 'Standard' ? subPath.substring(lastDot) : '.srt'
    return `${stem}.${tag}${ext}`
  }
  return `${subPath}.${tag}.srt`
}
