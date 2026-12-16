import { RefreshCw, FileUp, Languages, Sparkles, Layers, type LucideIcon } from 'lucide-react'

export type SubtitleAction = 'sync' | 'extract' | 'generate' | 'translate' | 'batch'

export interface FeatureConfig {
  id: SubtitleAction
  label: string
  shortDesc: string
  headerTitle: string
  headerDesc: string
  logLabel: string
  batchLabel?: string
  batchDesc?: string
  icon: LucideIcon
  badge: string | null
}

export const FEATURES: readonly FeatureConfig[] = [
  {
    id: 'sync',
    label: 'Synchronize Subtitle',
    shortDesc: 'Align existing subtitle file (.srt) with movie audio',
    headerTitle: 'Synchronize Subtitles',
    headerDesc: 'Align out-of-sync subtitle files (.srt) automatically with movie audio',
    logLabel: 'Synchronize Subtitle',
    batchLabel: 'Synchronize',
    batchDesc: 'Align series episodes with subtitles',
    icon: RefreshCw,
    badge: null
  },
  {
    id: 'extract',
    label: 'Extract Subtitle',
    shortDesc: 'Extract embedded tracks from MKV / MP4 containers',
    headerTitle: 'Extract Encoded Subtitles',
    headerDesc: 'Extract embedded subtitle streams from MKV or MP4 video containers',
    logLabel: 'Extract Subtitle',
    batchLabel: 'Extract',
    batchDesc: 'Extract embedded subtitle tracks from video files',
    icon: FileUp,
    badge: null
  },
  {
    id: 'translate',
    label: 'Translate Subtitle',
    shortDesc: 'Translate subtitle dialogue into other languages with AI',
    headerTitle: 'Translate Subtitles (Cloud AI)',
    headerDesc: 'Translate subtitle dialogue into other languages using Cloud AI (Gemini / OpenAI)',
    logLabel: 'Translate Subtitle (Cloud AI)',
    batchLabel: 'Translate (AI)',
    batchDesc: 'Translate subtitles with AI',
    icon: Languages,
    badge: null
  },
  {
    id: 'generate',
    label: 'Generate Subtitle',
    shortDesc: 'Transcribe speech to text offline using Whisper AI',
    headerTitle: 'Generate Subtitles (Whisper AI)',
    headerDesc: 'Transcribe speech from movie audio using local offline Whisper AI',
    logLabel: 'Generate Subtitle (Whisper AI)',
    batchLabel: 'Generate (Whisper)',
    batchDesc: 'Transcribe speech with Whisper AI',
    icon: Sparkles,
    badge: null
  },
  {
    id: 'batch',
    label: 'Batch Process',
    shortDesc: 'Queue multiple movies or TV series to sync, generate, or translate',
    headerTitle: 'Batch Queue Processing',
    headerDesc: 'Queue multiple TV series episodes or movie files to synchronize, generate, or translate in sequence',
    logLabel: 'Batch Process',
    icon: Layers,
    badge: null
  }
]

export const BATCH_FEATURES = FEATURES.filter(
  (f): f is FeatureConfig & { id: Exclude<SubtitleAction, 'batch'> } => f.id !== 'batch'
)

export function getFeatureConfig(action: SubtitleAction): FeatureConfig {
  return FEATURES.find((f) => f.id === action) ?? FEATURES[0]
}
