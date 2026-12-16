import React from 'react'
import { Sparkles } from 'lucide-react'
import { GenerateConfig } from './Step2Generate'
import { StepCard } from './common/StepCard'
import { Step3ActionFooter } from './common/Step3ActionFooter'
import { StepSummaryBanner } from './common/StepSummaryBanner'

interface Step3GenerateProps {
  unlocked: boolean
  isGenerating: boolean
  config: GenerateConfig
  selectedTrack?: number | null
  progress: number
  statusMessage: string
  lastOutputDir: string | null
  onStartGenerate: () => void
  onCancelGenerate: () => void
  onOpenFolder: () => void
}

export const Step3Generate: React.FC<Step3GenerateProps> = ({
  unlocked,
  isGenerating,
  config,
  selectedTrack,
  progress,
  statusMessage,
  lastOutputDir,
  onStartGenerate,
  onCancelGenerate,
  onOpenFolder
}) => {
  return (
    <StepCard
      step={3}
      title="Generate Subtitle with Whisper AI"
      unlocked={unlocked}
      lockedMessage="Select reference movie in Step 1 first"
    >
      {/* Summary Banner */}
      <StepSummaryBanner
        icon={<Sparkles className="w-4 h-4" />}
        title="Ready to transcribe speech into subtitles"
      >
        The offline Whisper AI engine will extract audio from track #{selectedTrack ?? 0} and transcribe dialogue into a{' '}
        <span className="font-bold uppercase text-blue-600 dark:text-blue-400">
          .{config.format}
        </span>{' '}
        file using the{' '}
        <span className="font-bold uppercase text-blue-600 dark:text-blue-400">
          {config.modelQuality}
        </span>{' '}
        model.
      </StepSummaryBanner>

      {/* Reusable Execution, Progress & Output Action Footer */}
      <Step3ActionFooter
        isRunning={isGenerating}
        unlocked={unlocked}
        progress={progress}
        statusMessage={statusMessage}
        onStart={onStartGenerate}
        onCancel={onCancelGenerate}
        startIcon={<Sparkles className="w-4 h-4" />}
        startLabel="Generate Subtitle File (.SRT)"
        runningLabel="Cancel Generation"
        lastOutputDir={lastOutputDir}
        onOpenFolder={onOpenFolder}
      />
    </StepCard>
  )
}
