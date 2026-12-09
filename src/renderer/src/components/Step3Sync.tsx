import React from 'react'
import { Zap, Search, Scissors, RefreshCw, Sparkles, Volume2, FileText, FolderOpen, X } from 'lucide-react'
import { StepCard } from './common/StepCard'
import { Step3ActionFooter } from './common/Step3ActionFooter'
import { SubtitleTrack } from './Step1Video'

export type SyncMode = 'Standard' | 'Smart' | 'Split sync'
export type SyncReferenceType = 'audio' | 'embedded-sub' | 'external-sub'

export interface RecommendationData {
  mode: SyncMode
  title: string
  hint: string
  type: 'warning' | 'success' | 'info'
  recapInfo?: {
    cueCount: number
    endMs: number
    endTimeStr: string
  } | null
}

interface Step3SyncProps {
  unlocked: boolean
  isSyncing: boolean
  syncMode: SyncMode
  setSyncMode: (m: SyncMode) => void
  recommendation?: RecommendationData | null
  userSelectedMode?: boolean
  recommendedMode?: string | null
  recommendedReason?: string | null
  progress: number
  statusMessage: string
  lastOutputDir: string | null
  onStartSync: () => void
  onCancelSync: () => void
  onOpenFolder: () => void
  subtitleTracks?: SubtitleTrack[]
  referenceType?: SyncReferenceType
  setReferenceType?: (t: SyncReferenceType) => void
  referenceSubTrackIndex?: number | null
  setReferenceSubTrackIndex?: (idx: number) => void
  referenceSubPath?: string | null
  onBrowseReferenceSub?: () => void
  onClearReferenceSub?: () => void
  skipIntroRecap?: boolean
  setSkipIntroRecap?: (skip: boolean) => void
}

export const Step3Sync: React.FC<Step3SyncProps> = ({
  unlocked,
  isSyncing,
  syncMode,
  setSyncMode,
  recommendation,
  userSelectedMode,
  recommendedMode,
  progress,
  statusMessage,
  lastOutputDir,
  onStartSync,
  onCancelSync,
  onOpenFolder,
  subtitleTracks = [],
  referenceType = 'audio',
  setReferenceType,
  referenceSubTrackIndex,
  setReferenceSubTrackIndex,
  referenceSubPath,
  onBrowseReferenceSub,
  onClearReferenceSub,
  skipIntroRecap = false,
  setSkipIntroRecap
}) => {
  const textSubTracks = subtitleTracks.filter((t) => t.isText)
  const hasTextSubTracks = textSubTracks.length > 0
  const modes: { id: SyncMode; title: string; desc: string; icon: any }[] = [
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

  return (
    <StepCard
      step={3}
      title="Synchronization"
      unlocked={unlocked}
      lockedMessage="Complete Steps 1 & 2 first"
    >
      {/* Analysis & Mode Recommendation Banner */}
      {recommendation && unlocked && (
        <div
          className={`mb-4 p-4 rounded-xl border transition-all duration-300 shadow-xs flex flex-col gap-2.5 ${
            recommendation.type === 'warning'
              ? 'bg-amber-50/90 border-amber-300/80 text-amber-950 dark:bg-amber-950/30 dark:border-amber-500/30 dark:text-amber-200'
              : recommendation.type === 'success'
              ? 'bg-emerald-50/90 border-emerald-300/80 text-emerald-950 dark:bg-emerald-950/30 dark:border-emerald-500/30 dark:text-emerald-200'
              : 'bg-blue-50/90 border-blue-200 text-blue-950 dark:bg-blue-950/30 dark:border-blue-500/30 dark:text-blue-200'
          }`}
        >
          <div className="font-bold text-xs sm:text-sm flex items-start gap-2 leading-snug">
            <span className="w-5 shrink-0 text-center text-sm leading-none">
              {recommendation.type === 'warning' ? '⚡' : recommendation.type === 'success' ? '✅' : '🎬'}
            </span>
            <span className="font-semibold">{recommendation.title.replace(/^[⚡✅🎬💡⚠️]\s*/, '')}</span>
          </div>

          <div className="text-xs text-app-text flex items-start gap-2 leading-relaxed">
            <span className="w-5 shrink-0 text-center text-sm leading-none">💡</span>
            <span>{recommendation.hint.replace(/^💡\s*/, '')}</span>
          </div>

          <div className="text-[11px] font-medium text-app-text-muted flex items-start gap-2 leading-relaxed">
            <span className="w-5 shrink-0 text-center text-sm leading-none">🎯</span>
            <div>
              {!userSelectedMode ? (
                <span>
                  Automatically selected &quot;{recommendation.mode}&quot; according to recommendation.{' '}
                  {recommendation.mode === 'Split sync'
                    ? 'If it does not fix the subtitle, try "Smart" mode or check if the audio track matches.'
                    : "If it does not fix the subtitle, try again and select the 'Split sync' option."}
                </span>
              ) : (
                <span>
                  Selected &quot;{syncMode}&quot;
                  {recommendation.mode && recommendation.mode !== syncMode ? ` (Recommended: "${recommendation.mode}")` : ''}.{' '}
                  {syncMode === 'Split sync'
                    ? 'If it does not fix the subtitle, try "Smart" mode or verify the audio track.'
                    : "If it does not fix the subtitle, try again and select the 'Split sync' option."}
                </span>
              )}
            </div>
          </div>

          {recommendation.recapInfo && setSkipIntroRecap && (
            <label className="mt-1 pt-2 border-t border-current/15 flex items-center gap-2 text-xs cursor-pointer select-none">
              <input
                type="checkbox"
                disabled={isSyncing}
                checked={skipIntroRecap}
                onChange={(e) => setSkipIntroRecap(e.target.checked)}
                className="rounded border-app-card-border text-blue-600 focus:ring-blue-500 cursor-pointer"
              />
              <span>
                Intro recap detected (Cues 1–{recommendation.recapInfo.cueCount}, ends {recommendation.recapInfo.endTimeStr}) —{' '}
                <strong>Skip recap during sync</strong> (enable if your video has no recap)
              </span>
            </label>
          )}
        </div>
      )}

      {/* Reference Source Selector */}
      {setReferenceType && (
        <div
          className={`mb-4 p-3 rounded-xl border transition-colors ${
            unlocked
              ? 'bg-app-card-inner border-app-card-inner-border'
              : 'bg-app-card-locked border-app-card-border opacity-60 pointer-events-none'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-app-text-muted">Sync Reference:</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!unlocked || isSyncing}
                onClick={() => setReferenceType('audio')}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer disabled:cursor-not-allowed ${
                  referenceType === 'audio'
                    ? 'bg-blue-50 border-blue-500 text-blue-700 dark:bg-blue-950/50 dark:border-blue-500 dark:text-blue-300'
                    : 'bg-app-card border-app-card-border text-app-text-muted hover:text-app-text'
                }`}
              >
                <Volume2 className="w-3.5 h-3.5" />
                Video Audio Track
              </button>

              <button
                type="button"
                disabled={!unlocked || isSyncing || !hasTextSubTracks}
                title={
                  hasTextSubTracks
                    ? 'Sync against an embedded text subtitle track from this video (.srt → .srt)'
                    : 'No embedded text subtitle tracks found in this video'
                }
                onClick={() => setReferenceType('embedded-sub')}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  referenceType === 'embedded-sub'
                    ? 'bg-blue-50 border-blue-500 text-blue-700 dark:bg-blue-950/50 dark:border-blue-500 dark:text-blue-300'
                    : 'bg-app-card border-app-card-border text-app-text-muted hover:text-app-text'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                Embedded Subtitle
              </button>

              <button
                type="button"
                disabled={!unlocked || isSyncing}
                onClick={() => {
                  setReferenceType('external-sub')
                  if (!referenceSubPath && onBrowseReferenceSub) {
                    onBrowseReferenceSub()
                  }
                }}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer disabled:cursor-not-allowed ${
                  referenceType === 'external-sub'
                    ? 'bg-blue-50 border-blue-500 text-blue-700 dark:bg-blue-950/50 dark:border-blue-500 dark:text-blue-300'
                    : 'bg-app-card border-app-card-border text-app-text-muted hover:text-app-text'
                }`}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Reference .srt
              </button>
            </div>
          </div>

          {referenceType === 'embedded-sub' && hasTextSubTracks && (
            <div className="mt-2.5 pt-2.5 border-t border-app-card-inner-border flex items-center justify-between gap-2">
              <span className="text-[11px] text-app-text-muted">Embedded track:</span>
              <select
                disabled={!unlocked || isSyncing}
                value={referenceSubTrackIndex ?? textSubTracks[0].index}
                onChange={(e) => setReferenceSubTrackIndex?.(Number(e.target.value))}
                className="text-xs bg-app-card border border-app-card-border rounded-lg px-2 py-1 text-app-text max-w-xs focus:outline-none focus:border-blue-500"
              >
                {textSubTracks.map((t) => (
                  <option key={t.index} value={t.index}>
                    Track #{t.index} — {t.language.toUpperCase()}
                    {t.title ? ` (${t.title})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {referenceType === 'external-sub' && (
            <div className="mt-2.5 pt-2.5 border-t border-app-card-inner-border flex items-center justify-between gap-2">
              <span className="text-[11px] text-app-text-muted truncate">
                {referenceSubPath ? (
                  <>
                    Reference: <span className="font-medium text-app-text">{referenceSubPath.split(/[\\/]/).pop()}</span>
                  </>
                ) : (
                  'No reference .srt selected'
                )}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={!unlocked || isSyncing}
                  onClick={onBrowseReferenceSub}
                  className="text-[11px] font-medium px-2 py-1 rounded-md bg-app-card border border-app-card-border hover:border-blue-400 text-app-text cursor-pointer"
                >
                  {referenceSubPath ? 'Change' : 'Browse .srt'}
                </button>
                {referenceSubPath && onClearReferenceSub && (
                  <button
                    type="button"
                    disabled={!unlocked || isSyncing}
                    onClick={onClearReferenceSub}
                    title="Clear reference subtitle"
                    className="p-1 rounded-md text-app-text-muted hover:text-rose-500 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Mode Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
        {modes.map((m) => {
          const Icon = m.icon
          const selected = syncMode === m.id
          const isRec = recommendedMode === m.id

          return (
            <div
              key={m.id}
              onClick={() => unlocked && !isSyncing && setSyncMode(m.id)}
              className={`p-3.5 rounded-xl border relative transition-all duration-200 ${
                unlocked
                  ? selected
                    ? 'bg-blue-50 border-2 border-blue-600 shadow-xs dark:bg-blue-950/50 dark:border-blue-500 cursor-pointer'
                    : 'bg-app-card-inner hover:bg-app-card-inner-hover border-app-card-inner-border hover:border-blue-400 shadow-2xs cursor-pointer'
                  : selected
                    ? 'bg-app-card-locked border-2 border-app-card-border opacity-70'
                    : 'bg-app-card-locked border border-app-card-border opacity-60'
              } ${!unlocked || isSyncing ? 'cursor-not-allowed pointer-events-none' : ''}`}
            >
              {isRec && unlocked && (
                <span className="absolute -top-2.5 right-2 text-[10px] font-bold uppercase tracking-wider bg-app-primary text-app-primary-fg px-2 py-0.5 rounded-full shadow-xs flex items-center gap-1">
                  <Sparkles className="w-2.5 h-2.5" /> Best Match
                </span>
              )}
              <div className="flex items-center gap-2.5 mb-1.5">
                <div
                  className={`p-1.5 rounded-lg transition-colors ${
                    unlocked && selected
                      ? 'bg-app-primary text-app-primary-fg shadow-2xs'
                      : 'bg-app-card-inner-hover text-app-text-muted border border-app-card-inner-border'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <h3 className={`text-sm font-bold ${unlocked ? 'text-app-text' : 'text-app-text-muted'}`}>
                  {m.title}
                </h3>
              </div>
              <p className="text-xs leading-relaxed text-app-text-muted">
                {m.desc}
              </p>
            </div>
          )
        })}
      </div>

      {/* Reusable Action, Progress & Open Destination Footer */}
      <Step3ActionFooter
        isRunning={isSyncing}
        unlocked={unlocked}
        progress={progress}
        statusMessage={statusMessage}
        onStart={onStartSync}
        onCancel={onCancelSync}
        startIcon={<RefreshCw className="w-4 h-4" />}
        startLabel="Synchronize Subtitles"
        runningLabel="Cancel Synchronization"
        lastOutputDir={lastOutputDir}
        onOpenFolder={onOpenFolder}
      />
    </StepCard>
  )
}
