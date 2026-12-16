import { Zap, Search, Scissors, type LucideIcon } from 'lucide-react'

export type SyncMode = 'Standard' | 'Smart' | 'Split sync'
export type BatchSyncModeOption = 'Best Match' | SyncMode

export interface SyncModeConfig {
  id: SyncMode
  title: string
  desc: string
  icon: LucideIcon
}

export const SYNC_MODES: readonly SyncModeConfig[] = [
  {
    id: 'Standard',
    title: 'Standard',
    desc: 'Fast 1-pass alignment. Best for fixed time shift.',
    icon: Zap
  },
  {
    id: 'Smart',
    title: 'Smart',
    desc: '4-pass scoring algorithm. Fixes speed & fps drift.',
    icon: Search
  },
  {
    id: 'Split sync',
    title: 'Split sync',
    desc: 'Piecewise alignment for different cuts & TV ads.',
    icon: Scissors
  }
]

export const BATCH_SYNC_MODES: readonly { id: BatchSyncModeOption; label: string }[] = [
  { id: 'Best Match', label: '✨ Best Match' },
  { id: 'Standard', label: 'Standard' },
  { id: 'Smart', label: 'Smart' },
  { id: 'Split sync', label: 'Split Sync' }
]
