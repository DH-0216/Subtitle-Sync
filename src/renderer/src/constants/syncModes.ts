import { Zap, Search, Scissors, type LucideIcon } from 'lucide-react'
import {
  SYNC_MODE_META,
  BATCH_SYNC_MODES,
  type SyncMode,
  type BatchSyncModeOption,
  type SyncReferenceType
} from '@shared/syncModes'

export type { SyncMode, BatchSyncModeOption, SyncReferenceType }
export { BATCH_SYNC_MODES }

export interface SyncModeConfig {
  id: SyncMode
  title: string
  desc: string
  icon: LucideIcon
}

const SYNC_MODE_ICONS: Record<SyncMode, LucideIcon> = {
  Standard: Zap,
  Smart: Search,
  'Split sync': Scissors
}

export const SYNC_MODES: readonly SyncModeConfig[] = SYNC_MODE_META.map((meta) => ({
  id: meta.id,
  title: meta.title,
  desc: meta.desc,
  icon: SYNC_MODE_ICONS[meta.id]
}))
