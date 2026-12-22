/**
 * Pure TypeScript Synchronization Engines: Standard, Smart (4-Pass), and Split Sync.
 * Executes bin/ffsubsync.exe directly as a child process and streams progress.
 */
import { spawn, ChildProcess } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import { join, dirname } from 'path'
import { MAX_WAV_BYTES } from './limits'
import { getFfsubsyncPath, getFfmpegPath, killProcessTree, probeVideoFile, INPUT_FORMAT_ARGS } from './media'
import {
  pathTaken,
  sanitizeOutputSrt,
  parseSrt,
  writeSrt,
  tagSrtCuesForSplit,
  repairSplitOutputWithTags,
  hasSteadySegmentOffsets,
  isNonDialogueCue,
  readSubtitleFile,
  assToSrtText,
  splitEdgeBanners,
  reattachEdgeBanners,
  isRecapKeywordText,
  isStyledRecapCue,
  SrtCue
} from './srtTools'
import type { SyncMode } from '@shared/syncModes'

export interface SyncOptions {
  video: string
  sub: string
  out: string
  mode: SyncMode
  trackIndex?: number | null
  subFps?: number | null
  referenceSubPath?: string | null
}

export type LogCallback = (line: string) => void
export type StatusCallback = (status: string) => void
export type ProgressCallback = (percent: number, message?: string) => void

export const SCORE_REGEX = /score\D{0,6}(-?\d+(?:\.\d+)?)/i
const PERCENT_REGEX = /(?:^|\D)(\d{1,3})%(?:\D|$)/
export const OFFSET_SEC_REGEX = /offset\s+seconds:\s*(-?\d+(?:\.\d+)?)/i
export const SPLIT_SEG_REGEX = /(\d+)\s+cue\(s\)\s+offset\s+(-?\d+(?:\.\d+)?)s/i

export interface SplitSegmentInfo {
  cues: number
  offsetSec: number
}

/**
 * Next, wider Pass 2 search window when a big scene (>= 25 cues) hit the current window's edge:
 * 1.5x the first window, then ±900s. Jumping straight to ±900s lets ffsubsync re-scale speed.
 */
export function nextPass2Window(currentMaxSec: number, firstMaxSec: number, segments: SplitSegmentInfo[]): number | null {
  if (currentMaxSec >= 900) return null
  if (!segments.some((seg) => seg.cues >= 25 && Math.abs(seg.offsetSec) >= currentMaxSec - 5)) return null
  const step = Math.min(900, Math.round(firstMaxSec * 1.5))
  return currentMaxSec < step ? step : 900
}

/** True when `shifted` is `orig` re-timed at a different speed (e.g. 23.976 -> 25 fps), not only offset. */
export function isSpeedScaled(orig: SrtCue[], shifted: SrtCue[]): boolean {
  if (shifted.length < 2 || orig.length < shifted.length) return false
  // Pass 1 may drop cues (start < 0), so pair its first/last cue with the original cue of the same text
  const first = orig.findIndex((c) => c.text.trim() === shifted[0].text.trim())
  const last = orig[orig.length - 1]
  if (first < 0 || last.text.trim() !== shifted[shifted.length - 1].text.trim()) return false
  const origSpan = last.startMs - orig[first].startMs
  const shiftedSpan = shifted[shifted.length - 1].startMs - shifted[0].startMs
  return origSpan > 60_000 && Math.abs(shiftedSpan / origSpan - 1) > 0.002
}

export class SyncEngine {
  private currentProc: ChildProcess | null = null
  private cancelled = false
  private currentOut: string | null = null
  private pendingPassResolve: ((val: { code: number; score: number | null; offsetSec: number | null; splitSegments: SplitSegmentInfo[] }) => void) | null = null

  constructor(
    private onLog: LogCallback,
    private onStatus: StatusCallback,
    private onProgress: ProgressCallback = () => {}
  ) {}

  private tempDir: string | null = null

  public cancel(): void {
    this.cancelled = true
    const proc = this.currentProc
    this.currentProc = null
    if (proc) {
      killProcessTree(proc)
    }
    if (this.pendingPassResolve) {
      const res = this.pendingPassResolve
      this.pendingPassResolve = null
      res({ code: -1, score: null, offsetSec: null, splitSegments: [] })
    }
    if (this.tempDir) {
      try {
        fs.rmSync(this.tempDir, { recursive: true, force: true })
      } catch (e) {}
    }
    // Delete any partial output file if it was created on disk
    if (this.currentOut && fs.existsSync(this.currentOut)) {
      try {
        fs.unlinkSync(this.currentOut)
      } catch (e) {}
    }
  }

  public isCancelled(): boolean {
    return this.cancelled
  }

  private buildArgs(video: string, sub: string, out: string, extra: string[] = []): string[] {
    const args = [video, '-i', sub, '-o', out]
    return args.concat(extra)
  }

  /**
   * Run a single pass of ffsubsync.exe
   */
  public runSinglePass(
    video: string,
    sub: string,
    out: string,
    extra: string[] = [],
    onPassProgress?: (pct: number) => void
  ): Promise<{ code: number; score: number | null; offsetSec: number | null; splitSegments: SplitSegmentInfo[] }> {
    return new Promise((resolve) => {
      if (this.cancelled) {
        resolve({ code: -1, score: null, offsetSec: null, splitSegments: [] })
        return
      }

      this.pendingPassResolve = resolve

      const ffsubsync = getFfsubsyncPath()
      const ffmpeg = getFfmpegPath()
      const binDir = dirname(ffsubsync)
      const ffmpegDir = dirname(ffmpeg)
      const augmentedPath = [
        binDir,
        ffmpegDir,
        process.env.PATH || ''
      ].filter(Boolean).join(process.platform === 'win32' ? ';' : ':')

      // --ffmpeg-path keeps ffsubsync from searching PATH for ffmpeg/ffprobe
      const args = this.buildArgs(video, sub, out, ffmpegDir === '.' ? extra : [...extra, '--ffmpeg-path', ffmpegDir])

      const proc = spawn(ffsubsync, args, {
        windowsHide: true,
        cwd: binDir,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          // ffsubsync's log wraps at 80 columns by default, which can split "score: 123" over two lines
          COLUMNS: '1000',
          PATH: augmentedPath
        }
      })
      this.currentProc = proc

      let score: number | null = null
      let offsetSec: number | null = null
      let estimatedProgress = 10
      const splitSegments: SplitSegmentInfo[] = []

      // A line can arrive split across two chunks; keep the unfinished tail per stream until its newline arrives
      const pendingTail = new Map<NodeJS.ReadableStream, string>()
      const handleOutputChunk = (stream: NodeJS.ReadableStream, d: Buffer | null) => {
        const isFinal = d === null
        const text = (pendingTail.get(stream) || '') + (d ? d.toString('utf-8') : '')
        const lines = text.split(/\r?\n|\r/)
        pendingTail.set(stream, isFinal ? '' : lines.pop() || '')
        if (this.cancelled) return
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed) continue
          // The app ships no ffprobe, so ffsubsync's two warnings about it are expected noise
          if (/ffprobe unavailable|WARNING\s+\[WinError 2\].*speech_transformers/.test(trimmed)) continue
          this.onLog(trimmed)

          // Parse explicit percentage if present (monotonic only)
          const pctMatch = trimmed.match(PERCENT_REGEX)
          if (pctMatch) {
            const p = parseInt(pctMatch[1], 10)
            if (p >= estimatedProgress && p <= 100) {
              estimatedProgress = p
              onPassProgress?.(estimatedProgress)
            }
          } else {
            // Heuristic progress updates from stage text
            const lower = trimmed.toLowerCase()
            if (lower.includes('extracting') || lower.includes('audio')) {
              estimatedProgress = Math.max(estimatedProgress, 20)
              onPassProgress?.(estimatedProgress)
            } else if (lower.includes('speech') || lower.includes('vad') || lower.includes('detected encoding')) {
              estimatedProgress = Math.max(estimatedProgress, 45)
              onPassProgress?.(estimatedProgress)
            } else if (lower.includes('correlat') || lower.includes('fft') || lower.includes('matrix')) {
              estimatedProgress = Math.max(estimatedProgress, 70)
              onPassProgress?.(estimatedProgress)
            } else if (lower.includes('align') || lower.includes('search') || lower.includes('offset')) {
              estimatedProgress = Math.max(estimatedProgress, 88)
              onPassProgress?.(estimatedProgress)
            }
          }

          const m = trimmed.match(SCORE_REGEX)
          if (m) {
            const parsed = parseFloat(m[1])
            if (!isNaN(parsed)) score = parsed
            estimatedProgress = Math.max(estimatedProgress, 95)
            onPassProgress?.(estimatedProgress)
          }

          const offMatch = trimmed.match(OFFSET_SEC_REGEX)
          if (offMatch) {
            const parsedOff = parseFloat(offMatch[1])
            if (!isNaN(parsedOff)) offsetSec = parsedOff
          }

          const segMatch = trimmed.match(SPLIT_SEG_REGEX)
          if (segMatch) {
            const cues = parseInt(segMatch[1], 10)
            const segOffsetSec = parseFloat(segMatch[2])
            if (!isNaN(cues) && !isNaN(segOffsetSec)) {
              splitSegments.push({ cues, offsetSec: segOffsetSec })
            }
          }
        }
      }

      for (const stream of [proc.stdout, proc.stderr]) {
        stream?.on('data', (d: Buffer) => handleOutputChunk(stream, d))
      }

      proc.on('close', (code, signal) => {
        if (this.currentProc === proc) {
          this.currentProc = null
        }
        // Flush any last line that had no trailing newline
        for (const stream of [proc.stdout, proc.stderr]) {
          if (stream) handleOutputChunk(stream, null)
        }
        if (this.pendingPassResolve === resolve) {
          this.pendingPassResolve = null
          const exitCode = code !== null ? code : (signal ? -1 : 1)
          if (exitCode === 0) {
            onPassProgress?.(100)
          }
          resolve({ code: exitCode, score, offsetSec, splitSegments })
        }
      })

      proc.on('error', (err) => {
        if (this.currentProc === proc) {
          this.currentProc = null
        }
        if (this.pendingPassResolve === resolve) {
          this.pendingPassResolve = null
          this.onLog(`[ERROR] Failed to launch ffsubsync: ${err.message}`)
          resolve({ code: 1, score: null, offsetSec: null, splitSegments: [] })
        }
      })
    })
  }

  /**
   * 1. Standard Sync: Fast single pass alignment
   */
  public async runStandard(options: SyncOptions): Promise<{ success: boolean; score: number | null }> {
    this.currentOut = options.out
    const referenceInput = options.referenceSubPath || options.video
    this.onStatus(
      options.referenceSubPath
        ? 'Running Standard 1-pass synchronization (reference subtitle)...'
        : 'Running Standard 1-pass synchronization...'
    )
    this.onProgress(5, 'Initializing alignment engine...')
    const extra: string[] = []

    if (!options.referenceSubPath && options.trackIndex !== undefined && options.trackIndex !== null) {
      extra.push('--reference-stream', `0:a:${options.trackIndex}`)
    }
    if (options.subFps) {
      extra.push('--sub-fps', String(options.subFps))
    }

    const { code, score } = await this.runSinglePass(
      referenceInput,
      options.sub,
      options.out,
      extra,
      (passPct) => {
        const scaled = Math.min(98, Math.max(5, passPct))
        this.onProgress(scaled, `Synchronizing... (${scaled}%)`)
      }
    )

    // If cancelled or failed, remove partial output file
    if (this.cancelled || code !== 0) {
      if (fs.existsSync(options.out)) {
        try {
          fs.unlinkSync(options.out)
        } catch (e) {}
      }
      return { success: false, score: null }
    }

    // Verify output file was successfully generated and contains content
    if (!fs.existsSync(options.out) || fs.statSync(options.out).size === 0) {
      this.onLog(`[ERROR] Alignment engine finished without generating output file: "${options.out}"`)
      if (fs.existsSync(options.out)) {
        try {
          fs.unlinkSync(options.out)
        } catch (e) {}
      }
      return { success: false, score: null }
    }

    sanitizeOutputSrt(options.out)

    this.onProgress(100, 'Synchronization complete!')
    return { success: true, score }
  }

  /**
   * 2. Smart Sync: 4-Pass scoring algorithm
   */
  public async runSmart(options: SyncOptions): Promise<{ success: boolean; score: number | null }> {
    this.currentOut = options.out
    const referenceInput = options.referenceSubPath || options.video
    const extraBase: string[] = []
    if (!options.referenceSubPath && options.trackIndex !== undefined && options.trackIndex !== null) {
      extraBase.push('--reference-stream', `0:a:${options.trackIndex}`)
    }
    if (options.subFps) {
      extraBase.push('--sub-fps', String(options.subFps))
    }

    const tempDir = fs.mkdtempSync(join(os.tmpdir(), 'subsync_smart_'))
    this.tempDir = tempDir
    const passes = options.referenceSubPath
      ? [
          { name: 'Base search', flags: [] as string[], reuseSpeech: false },
          { name: 'Wide search (±15m)', flags: ['--max-offset-seconds', '900'], reuseSpeech: false },
          { name: 'Speed drift correction (--gss)', flags: ['--gss'], reuseSpeech: false }
        ]
      : [
          { name: 'Base search', flags: [] as string[], reuseSpeech: false },
          { name: 'Wide search (±15m)', flags: ['--max-offset-seconds', '900'], reuseSpeech: true },
          { name: 'Speed drift correction (--gss)', flags: ['--gss'], reuseSpeech: true },
          { name: 'Auditok speech detector', flags: ['--vad', 'auditok'], reuseSpeech: false }
        ]

    // The video's speech is detected once: pass 1 saves it (--serialize-speech writes <video name>.npz next to
    // the video) and the passes using the same detector read that file instead of decoding the movie again.
    // Skipped if a file with that name already exists, so a user's own file is never overwritten or moved.
    const videoNpzPath = !options.referenceSubPath && options.video ? options.video.replace(/\.[^./\\]+$/, '') + '.npz' : ''
    let serializeSpeech = Boolean(videoNpzPath) && !pathTaken(videoNpzPath)
    const createdVideoNpz = serializeSpeech
    let speechCachePath: string | null = null
    const extraWithoutStream = options.subFps ? ['--sub-fps', String(options.subFps)] : []

    let bestScore = -Infinity
    let bestFile: string | null = null

    try {
      const passWeight = 100 / passes.length
      for (let i = 0; i < passes.length; i++) {
        if (this.cancelled) break
        const p = passes[i]
        const passBasePct = Math.round(i * passWeight)
        const statusText = `Smart Sync: Pass ${i + 1}/${passes.length} (${p.name})`
        this.onStatus(statusText)
        this.onLog(`\n--- Pass ${i + 1}/${passes.length}: ${p.name} ---`)

        const passOut = join(tempDir, `pass_${i}.srt`)
        const useCache = p.reuseSpeech && speechCachePath !== null
        // The cached speech already comes from the chosen audio track, so no --reference-stream with it
        const flags = useCache ? [...extraWithoutStream, ...p.flags] : [...extraBase, ...p.flags]
        const passRef = useCache ? (speechCachePath as string) : referenceInput
        const serializeThisPass = i === 0 && serializeSpeech
        const onPassProgress = (passPct: number) => {
          const overallPct = Math.min(98, Math.round(passBasePct + passPct * (passWeight / 100)))
          this.onProgress(overallPct, `${statusText} - ${overallPct}%`)
        }

        let res = await this.runSinglePass(
          passRef,
          options.sub,
          passOut,
          serializeThisPass ? [...flags, '--serialize-speech'] : flags,
          onPassProgress
        )
        if (serializeThisPass && res.code !== 0 && !this.cancelled) {
          // Saving the speech file can fail (e.g. read-only folder): run the pass again exactly as before
          this.onLog('[SMART] Could not cache speech data; running pass 1 again without it.')
          serializeSpeech = false
          res = await this.runSinglePass(passRef, options.sub, passOut, flags, onPassProgress)
        }
        if (serializeThisPass && fs.existsSync(videoNpzPath)) {
          try {
            const cached = join(tempDir, 'speech.npz')
            fs.copyFileSync(videoNpzPath, cached)
            fs.unlinkSync(videoNpzPath)
            speechCachePath = cached
          } catch {}
        }
        const currentScore = res.score ?? 0

        this.onLog(`Pass ${i + 1} finished with score: ${res.score ?? 'N/A'}`)

        if (res.code === 0 && currentScore > bestScore && fs.existsSync(passOut) && fs.statSync(passOut).size > 0) {
          bestScore = currentScore
          bestFile = passOut
        }
      }

      if (!this.cancelled && bestFile && fs.existsSync(bestFile) && fs.statSync(bestFile).size > 0) {
        fs.copyFileSync(bestFile, options.out)
        sanitizeOutputSrt(options.out)
        this.onProgress(100, 'Smart sync complete!')
        return { success: true, score: bestScore > -Infinity ? bestScore : null }
      }
    } finally {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true })
      } catch (e) {}
      // Never leave our speech cache file in the user's video folder (e.g. after cancel)
      if (createdVideoNpz && fs.existsSync(videoNpzPath)) {
        try {
          fs.unlinkSync(videoNpzPath)
        } catch (e) {}
      }
      if (this.cancelled && fs.existsSync(options.out)) {
        try {
          fs.unlinkSync(options.out)
        } catch (e) {}
      }
    }

    return { success: false, score: null }
  }

  /**
   * Extract a 16kHz mono WAV from a video audio stream into our temp directory.
   * For 5.1/7.1 surround tracks, prioritizes the Center dialogue channel so music/SFX
   * do not drown out speech detection; falls back to standard mono downmix if needed.
   */
  private async extractDialogueAudioWav(
    video: string,
    trackIndex: number | null | undefined,
    channels: number,
    outWavPath: string
  ): Promise<boolean> {
    const runFfmpeg = (useCenterPan: boolean): Promise<boolean> =>
      new Promise((resolve) => {
        if (this.cancelled) {
          resolve(false)
          return
        }
        const ffmpeg = getFfmpegPath()
        const mapStream = trackIndex !== undefined && trackIndex !== null ? `0:a:${trackIndex}` : '0:a:0'
        const args = ['-y', ...INPUT_FORMAT_ARGS, '-i', video, '-map', mapStream, '-vn', '-ar', '16000']
        if (useCenterPan) {
          args.push('-af', 'pan=mono|c0=0.7*FC+0.3*FL+0.3*FR')
        } else {
          args.push('-ac', '1')
        }
        args.push('-fs', String(MAX_WAV_BYTES), '-f', 'wav', outWavPath)

        const proc = spawn(ffmpeg, args, {
          windowsHide: true,
          cwd: dirname(ffmpeg),
          // Nothing reads the output; an undrained pipe would stall ffmpeg
          stdio: 'ignore'
        })
        this.currentProc = proc

        proc.on('close', (code) => {
          if (this.currentProc === proc) {
            this.currentProc = null
          }
          const size = code === 0 && fs.existsSync(outWavPath) ? fs.statSync(outWavPath).size : 0
          // Reaching the cap means the audio was cut off
          resolve(!this.cancelled && size > 44 && size < MAX_WAV_BYTES)
        })

        proc.on('error', () => {
          if (this.currentProc === proc) {
            this.currentProc = null
          }
          resolve(false)
        })
      })

    if (channels >= 5) {
      const ok = await runFfmpeg(true)
      if (ok || this.cancelled) return ok
    }
    return runFfmpeg(false)
  }

  /**
   * 3. Split Sync: Multi-Candidate Global Anchor + Dynamic Piecewise Split + Monotonic Repair.
   */
  public async runSplit(options: SyncOptions): Promise<{ success: boolean; score: number | null }> {
    this.currentOut = options.out
    const isRefSub = Boolean(options.referenceSubPath)
    const referenceInput = options.referenceSubPath || options.video
    this.onStatus(
      isRefSub
        ? 'Running Split Sync (global anchor + reference subtitle cuts)...'
        : 'Running Split Sync (dialogue extraction + piecewise cut alignment)...'
    )
    this.onProgress(5, isRefSub ? 'Pass 1/2: Finding global alignment anchor...' : 'Preparing dialogue audio...')

    const tempDir = fs.mkdtempSync(join(os.tmpdir(), 'subsync_split_'))
    this.tempDir = tempDir
    const pass1Out = join(tempDir, 'pass1.srt')
    const pass2In = join(tempDir, 'pass2_in.srt')
    const pass2Out = join(tempDir, 'pass2_out.srt')
    const wavPath = join(tempDir, 'ref_audio.wav')
    const autoNpzPath = join(tempDir, 'ref_audio.npz')
    const webrtcNpzPath = join(tempDir, 'ref_webrtc.npz')
    const auditokNpzPath = join(tempDir, 'ref_auditok.npz')

    try {
      let refDurationSec: number | null = null
      let parsedRefCues: SrtCue[] = []
      let audioRefInput = referenceInput
      let audioRefIsWav = false
      let pass2RefInput = referenceInput
      let winningVad: 'webrtc' | 'auditok' = 'webrtc'

      if (isRefSub && options.referenceSubPath && fs.existsSync(options.referenceSubPath)) {
        try {
          parsedRefCues = parseSrt(assToSrtText(readSubtitleFile(options.referenceSubPath)))
          if (parsedRefCues.length > 0) {
            refDurationSec = parsedRefCues[parsedRefCues.length - 1].endMs / 1000
          }
        } catch {}
      } else if (!isRefSub && options.video) {
        let trackChannels = 2
        try {
          const probeRes = await probeVideoFile(options.video)
          refDurationSec = probeRes.details.durationSec
          const targetTrackIdx = options.trackIndex ?? 0
          const trackInfo = probeRes.tracks.find((t) => t.index === targetTrackIdx) || probeRes.tracks[0]
          if (trackInfo?.channels) {
            trackChannels = trackInfo.channels
          }
        } catch {}

        this.onLog(
          `[SPLIT] Extracting mono dialogue audio (${trackChannels >= 5 ? 'center-boosted surround' : 'standard'})...`
        )
        const extracted = await this.extractDialogueAudioWav(options.video, options.trackIndex, trackChannels, wavPath)
        if (this.cancelled) {
          return { success: false, score: null }
        }
        if (extracted) {
          audioRefInput = wavPath
          audioRefIsWav = true
          pass2RefInput = wavPath
        }
      }

      const buildBaseExtra = (useRefStream: boolean, serialize: boolean): string[] => {
        const extra = ['--max-offset-seconds', '900']
        if (useRefStream && !isRefSub && !audioRefIsWav && options.trackIndex !== undefined && options.trackIndex !== null) {
          extra.push('--reference-stream', `0:a:${options.trackIndex}`)
        }
        if (options.subFps) {
          extra.push('--sub-fps', String(options.subFps))
        }
        if (serialize) {
          extra.push('--serialize-speech')
        }
        return extra
      }

      // Isolate leading/trailing non-dialogue credit/title banners so long banners (e.g. 30s-200s)
      // do not skew Pass 1 framerate/offset or Pass 2 scene cuts.
      let rawInputCues: SrtCue[] = []
      try {
        if (fs.existsSync(options.sub)) {
          rawInputCues = parseSrt(assToSrtText(readSubtitleFile(options.sub)))
        }
      } catch {}

      const { leadingBanners, dialogueCues: origCues, trailingBanners } = splitEdgeBanners(rawInputCues)
      const hasIsolatedBanners = leadingBanners.length > 0 || trailingBanners.length > 0
      if (hasIsolatedBanners) {
        this.onLog(
          `[SPLIT] Isolated ${leadingBanners.length + trailingBanners.length} non-dialogue banner cue(s) during alignment.`
        )
      }
      // Align the parsed cues (banners removed, broken timings repaired) rather than the raw file
      let splitSubInput = options.sub
      if (origCues.length > 0) {
        splitSubInput = join(tempDir, 'dialogue_in.srt')
        fs.writeFileSync(splitSubInput, writeSrt(origCues), 'utf-8')
      }

      // Pass 1A: Base global anchor (WebRTC VAD for audio, or direct .srt)
      this.onStatus('Split Sync Pass 1/2: Finding global anchor...')
      this.onLog('--- Split Sync Pass 1/2: Global Anchor ---')
      const baseOut = join(tempDir, 'p1_base.srt')
      const baseRes = await this.runSinglePass(
        audioRefInput,
        splitSubInput,
        baseOut,
        buildBaseExtra(true, audioRefIsWav),
        (passPct) => {
          const maxPct = isRefSub ? 32 : 28
          const scaled = Math.min(maxPct, Math.max(10, Math.round(10 + (passPct / 100) * (maxPct - 10))))
          this.onProgress(scaled, `Split Sync: Global anchor (${scaled}%)...`)
        }
      )

      if (this.cancelled) {
        return { success: false, score: null }
      }

      let bestScore = -Infinity
      let bestOffsetSec: number | null = null
      let bestP1File: string | null = null
      let usedGss = false
      if (baseRes.code === 0 && fs.existsSync(baseOut) && fs.statSync(baseOut).size > 0) {
        bestScore = baseRes.score ?? 0
        bestOffsetSec = baseRes.offsetSec
        bestP1File = baseOut
      }

      if (audioRefIsWav && fs.existsSync(autoNpzPath)) {
        fs.copyFileSync(autoNpzPath, webrtcNpzPath)
        fs.unlinkSync(autoNpzPath)
        pass2RefInput = webrtcNpzPath
      }

      // Pass 1B: Score-gated speed drift check (--gss) on serialized .npz or .srt
      // Require >= 15% improvement so runtime diffs from scene cuts do not falsely trigger speed stretching
      const gssRef = !isRefSub && fs.existsSync(webrtcNpzPath) ? webrtcNpzPath : audioRefInput
      const gssOut = join(tempDir, 'p1_gss.srt')
      const gssExtra = buildBaseExtra(gssRef === options.video, false)
      gssExtra.push('--gss')
      this.onLog('--- Split Sync Pass 1B: Speed drift check (--gss) ---')
      const gssRes = await this.runSinglePass(gssRef, splitSubInput, gssOut, gssExtra, (passPct) => {
        const basePct = isRefSub ? 32 : 28
        const span = isRefSub ? 16 : 10
        const scaled = Math.min(basePct + span, Math.round(basePct + (passPct / 100) * span))
        this.onProgress(scaled, `Split Sync: Checking speed drift (${scaled}%)...`)
      })

      if (this.cancelled) {
        return { success: false, score: null }
      }

      if (
        gssRes.code === 0 &&
        fs.existsSync(gssOut) &&
        fs.statSync(gssOut).size > 0 &&
        (gssRes.score ?? 0) > (bestP1File ? bestScore * 1.15 : -Infinity)
      ) {
        bestScore = gssRes.score ?? 0
        bestOffsetSec = gssRes.offsetSec
        bestP1File = gssOut
        usedGss = true
        this.onLog(`[SPLIT] Speed drift correction improved score (${bestScore.toFixed(1)}) — using --gss anchor.`)
      }

      // Pass 1C (Video Audio only): Auditok VAD fallback/comparison for noisy or music-heavy tracks
      if (!isRefSub && !this.cancelled) {
        const auditokOut = join(tempDir, 'p1_auditok.srt')
        const auditokExtra = buildBaseExtra(true, audioRefIsWav)
        auditokExtra.push('--vad', 'auditok')
        this.onLog('--- Split Sync Pass 1C: Auditok speech detector check ---')
        const auditokRes = await this.runSinglePass(
          audioRefInput,
          splitSubInput,
          auditokOut,
          auditokExtra,
          (passPct) => {
            const scaled = Math.min(48, Math.max(38, Math.round(38 + (passPct / 100) * 10)))
            this.onProgress(scaled, `Split Sync: Testing Auditok VAD (${scaled}%)...`)
          }
        )

        if (this.cancelled) {
          return { success: false, score: null }
        }

        if (audioRefIsWav && fs.existsSync(autoNpzPath)) {
          fs.copyFileSync(autoNpzPath, auditokNpzPath)
          fs.unlinkSync(autoNpzPath)
        }

        if (
          auditokRes.code === 0 &&
          fs.existsSync(auditokOut) &&
          fs.statSync(auditokOut).size > 0 &&
          (auditokRes.score ?? 0) > bestScore
        ) {
          bestScore = auditokRes.score ?? 0
          bestOffsetSec = auditokRes.offsetSec
          bestP1File = auditokOut
          usedGss = false
          winningVad = 'auditok'
          if (fs.existsSync(auditokNpzPath)) {
            pass2RefInput = auditokNpzPath
          }
          this.onLog(`[SPLIT] Auditok VAD scored higher (${bestScore.toFixed(1)}) — using Auditok speech map.`)
        }
      }

      if (!bestP1File || !fs.existsSync(bestP1File)) {
        this.onLog('[ERROR] Split Sync Pass 1 (global anchor) failed to produce output.')
        return { success: false, score: null }
      }
      fs.copyFileSync(bestP1File, pass1Out)

      const pass1Cues = parseSrt(readSubtitleFile(pass1Out))
      if (pass1Cues.length === 0) {
        this.onLog('[ERROR] Split Sync Pass 1 produced no valid subtitle cues.')
        return { success: false, score: null }
      }

      // If Pass 1 dropped leading cues (< 0s), preserve them for Pass 2 cut alignment
      // (directly via origCues when --gss wasn't used, or by restoring cues whose shifted endMs > 200ms).
      const pass1DroppedCues = origCues.length > 0 && pass1Cues.length < origCues.length
      // Pass 2 runs with --no-fix-framerate, so raw cues must not replace Pass 1 when Pass 1 changed the speed
      const pass1Scaled = pass1DroppedCues && isSpeedScaled(origCues, pass1Cues)
      const usingOrigCuesForPass2 = !usedGss && !pass1Scaled && pass1DroppedCues
      let pass2AnchorCues = usingOrigCuesForPass2 ? origCues : pass1Cues
      if (usingOrigCuesForPass2) {
        this.onLog(
          `[SPLIT] Preserving ${origCues.length - pass1Cues.length} leading cue(s) clipped by Pass 1 global shift for Pass 2 cut alignment.`
        )
      } else if ((usedGss || pass1Scaled) && pass1DroppedCues) {
        const droppedCount = origCues.length - pass1Cues.length
        const firstPass1Text = pass1Cues[0]?.text?.trim()
        if (firstPass1Text && origCues[droppedCount]?.text?.trim() === firstPass1Text) {
          const initialShiftMs = pass1Cues[0].startMs - origCues[droppedCount].startMs
          const restoredLeading = origCues
            .slice(0, droppedCount)
            .filter((c) => c.endMs + initialShiftMs > 200)
            .map((c) => {
              const startMs = Math.max(0, Math.round(c.startMs + initialShiftMs))
              const endMs = Math.max(startMs + 200, Math.round(c.endMs + initialShiftMs))
              return { ...c, startMs, endMs }
            })
          if (restoredLeading.length > 0) {
            pass2AnchorCues = [...restoredLeading, ...pass1Cues].map((c, idx) => ({
              ...c,
              index: idx + 1
            }))
            this.onLog(
              `[SPLIT] Restored ${restoredLeading.length} leading cue(s) clipped at 00:00:00 by Pass 1 speed alignment.`
            )
          }
        }
      }

      // Compute dynamic Pass 2 search window from reference vs. dialogue runtime difference
      // (keeps search tight enough to prevent false -240s collisions while expanding for large cuts or ceiling hits)
      let dynamicMaxOffsetSec = 160
      try {
        const sourceDurationSec = pass2AnchorCues[pass2AnchorCues.length - 1].endMs / 1000
        if (refDurationSec !== null && refDurationSec > 0) {
          const diffSec = Math.abs(refDurationSec - sourceDurationSec)
          dynamicMaxOffsetSec = Math.min(900, Math.max(160, Math.ceil(diffSec + 60)))
        }
        if (usingOrigCuesForPass2 && bestOffsetSec !== null) {
          dynamicMaxOffsetSec = Math.min(
            900,
            Math.max(dynamicMaxOffsetSec, Math.ceil(Math.abs(bestOffsetSec) + 120))
          )
        }
      } catch {}

      this.onLog(`[SPLIT] Dynamic Pass 2 cut search window: ±${dynamicMaxOffsetSec}s`)

      // Pass 2: Piecewise split (--split-penalty 7 --no-fix-framerate) with [#idx] cue tracking
      const taggedInput = tagSrtCuesForSplit(pass2AnchorCues)
      // Lyrics/banners have no spoken counterpart and pull cut detection off; the repair step re-places
      // them from their neighbours' shift, as it does for any cue Pass 2 drops.
      const alignable = taggedInput.filter((_, i) => !isNonDialogueCue(pass2AnchorCues[i].text))
      fs.writeFileSync(pass2In, writeSrt(alignable.length >= taggedInput.length * 0.8 ? alignable : taggedInput), 'utf-8')

      const pass2UsingNpz = !isRefSub && (pass2RefInput === webrtcNpzPath || pass2RefInput === auditokNpzPath)
      const buildPass2Extra = (maxOffSec: number): string[] => {
        const extra = ['--split-penalty', '7', '--max-offset-seconds', String(maxOffSec), '--no-fix-framerate']
        if (!isRefSub && !pass2UsingNpz) {
          if (!audioRefIsWav && options.trackIndex !== undefined && options.trackIndex !== null) {
            extra.push('--reference-stream', `0:a:${options.trackIndex}`)
          }
          if (winningVad === 'auditok') {
            extra.push('--vad', 'auditok')
          }
        }
        return extra
      }

      this.onStatus('Split Sync: Aligning scene & commercial cuts...')
      this.onLog('\n--- Split Sync Pass 2/2: Piecewise Cut Alignment ---')
      let activePass2Out = pass2Out
      let pass2Res = await this.runSinglePass(
        pass2RefInput,
        pass2In,
        pass2Out,
        buildPass2Extra(dynamicMaxOffsetSec),
        (passPct) => {
          const scaled = Math.min(92, Math.max(50, Math.round(50 + (passPct / 100) * 42)))
          this.onProgress(scaled, `Split Sync: Aligning cuts (${scaled}%)...`)
        }
      )

      if (this.cancelled) {
        return { success: false, score: null }
      }

      // ffsubsync's split search can re-scale speed despite --no-fix-framerate; that output squeezes dialogue
      if (
        pass2Res.code === 0 &&
        fs.existsSync(pass2Out) &&
        !hasSteadySegmentOffsets(pass2AnchorCues, parseSrt(readSubtitleFile(pass2Out)))
      ) {
        this.onLog('[SPLIT] Pass 2 re-scaled subtitle speed — discarding it.')
        pass2Res = { ...pass2Res, code: -1 }
      }

      let currentMaxOffsetSec = dynamicMaxOffsetSec
      let retryMaxOffsetSec: number | null
      while (
        !this.cancelled &&
        pass2Res.code === 0 &&
        (retryMaxOffsetSec = nextPass2Window(currentMaxOffsetSec, dynamicMaxOffsetSec, pass2Res.splitSegments)) !== null
      ) {
        const pass2RetryOut = join(tempDir, `pass2_retry_${retryMaxOffsetSec}_out.srt`)
        this.onLog(
          `[SPLIT] Scene segment hit ±${currentMaxOffsetSec}s search ceiling — retrying with ±${retryMaxOffsetSec}s...`
        )
        this.onStatus('Split Sync: Expanding cut search window...')
        const retryRes = await this.runSinglePass(
          pass2RefInput,
          pass2In,
          pass2RetryOut,
          buildPass2Extra(retryMaxOffsetSec),
          (passPct) => {
            const scaled = Math.min(96, Math.max(92, Math.round(92 + (passPct / 100) * 4)))
            this.onProgress(scaled, `Split Sync: Expanding cut search (${scaled}%)...`)
          }
        )
        if (this.cancelled || retryRes.code !== 0 || !fs.existsSync(pass2RetryOut) || fs.statSync(pass2RetryOut).size === 0) break
        if (!hasSteadySegmentOffsets(pass2AnchorCues, parseSrt(readSubtitleFile(pass2RetryOut)))) {
          this.onLog(`[SPLIT] ±${retryMaxOffsetSec}s search re-scaled subtitle speed — keeping the earlier Pass 2 result.`)
          break
        }
        pass2Res = retryRes
        activePass2Out = pass2RetryOut
        currentMaxOffsetSec = retryMaxOffsetSec
      }

      if (this.cancelled) {
        return { success: false, score: null }
      }

      if (pass2Res.code === 0 && fs.existsSync(activePass2Out) && fs.statSync(activePass2Out).size > 0) {
        const pass2RawCues = parseSrt(readSubtitleFile(activePass2Out))
        if (pass2RawCues.length > 0) {
          const { cues: repairedCues, fixedCount } = repairSplitOutputWithTags(pass2AnchorCues, pass2RawCues)
          if (fixedCount > 0) {
            this.onLog(
              `[SPLIT-REPAIR] Preserved chronological order for ${fixedCount} unmatched/jumped cue(s).`
            )
          }

          let finalDialogue = repairedCues
          if (isRefSub && parsedRefCues.length > 0 && !this.cancelled) {
            finalDialogue = await this.recoverSwappedOpeningScene(
              pass2AnchorCues,
              repairedCues,
              parsedRefCues,
              tempDir
            )
          }

          const finalOutCues = reattachEdgeBanners(finalDialogue, origCues, leadingBanners, trailingBanners)
          fs.writeFileSync(options.out, writeSrt(finalOutCues), 'utf-8')
          sanitizeOutputSrt(options.out)
          this.onProgress(100, 'Split sync complete!')
          return { success: true, score: pass2Res.score ?? bestScore }
        }
      }

      // Safe fallback to Pass 1 if Pass 2 failed or returned empty
      this.onLog('[SPLIT] Pass 2 produced no cuts — using Pass 1 global alignment.')
      fs.writeFileSync(options.out, writeSrt(reattachEdgeBanners(pass1Cues, origCues, leadingBanners, trailingBanners)), 'utf-8')
      sanitizeOutputSrt(options.out)
      this.onProgress(100, 'Split sync complete!')
      return { success: true, score: bestScore > -Infinity ? bestScore : null }
    } finally {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true })
      } catch (e) {}
      if (this.cancelled && fs.existsSync(options.out)) {
        try {
          fs.unlinkSync(options.out)
        } catch (e) {}
      }
    }
  }

  /**
   * Recovers a short non-recap opening scene (5-20 cues) that was displaced when the
   * immediately following scene moved earlier in an alternate/Extended cut (scene swap).
   */
  private async recoverSwappedOpeningScene(
    anchorCues: SrtCue[],
    repairedCues: SrtCue[],
    refCues: SrtCue[],
    tempDir: string
  ): Promise<SrtCue[]> {
    if (anchorCues.length !== repairedCues.length || anchorCues.length < 30 || refCues.length < 15) {
      return repairedCues
    }

    // Find the first >=12s scene gap within the first 25 cues
    let sceneEndIdx = -1
    for (let i = 0; i < Math.min(24, anchorCues.length - 20); i++) {
      if (anchorCues[i + 1].startMs - anchorCues[i].endMs >= 12_000) {
        sceneEndIdx = i
        break
      }
    }
    if (sceneEndIdx < 4 || sceneEndIdx > 19) return repairedCues

    const sceneCount = sceneEndIdx + 1
    const sceneSlice = anchorCues.slice(0, sceneCount)
    const joinedText = sceneSlice.map((c) => c.text).join(' ')
    if (isRecapKeywordText(joinedText)) return repairedCues
    const styledRatio = sceneSlice.filter((c) => isStyledRecapCue(c.text)).length / sceneCount
    if (styledRatio >= 0.7) return repairedCues

    // Check if the following scene (>= 20 cues) shifted backwards by >= 30s over this opening scene
    const nextStartIdx = sceneCount
    const nextShiftMs = repairedCues[nextStartIdx].startMs - anchorCues[nextStartIdx].startMs
    if (nextShiftMs > -30_000) return repairedCues

    let nextEndIdx = nextStartIdx
    while (nextEndIdx + 1 < repairedCues.length) {
      const curShift = repairedCues[nextEndIdx + 1].startMs - anchorCues[nextEndIdx + 1].startMs
      if (curShift > -20_000 && nextEndIdx - nextStartIdx + 1 >= 20) break
      if (repairedCues[nextEndIdx + 1].startMs - repairedCues[nextEndIdx].endMs >= 45_000 && nextEndIdx - nextStartIdx + 1 >= 20) {
        break
      }
      nextEndIdx++
    }
    if (nextEndIdx - nextStartIdx + 1 < 20 || nextEndIdx + 1 >= repairedCues.length) {
      return repairedCues
    }

    // Also verify the opening scene was actually displaced (shifted backwards with N rather than keeping its >=12s gap)
    const repairedGap = repairedCues[nextStartIdx].startMs - repairedCues[sceneEndIdx].endMs
    if (repairedGap >= 10_000 && repairedCues[0].startMs >= anchorCues[0].startMs - 15_000) {
      return repairedCues
    }

    const windowStartMs = repairedCues[nextEndIdx].endMs + 2_000
    const windowEndMs = repairedCues[nextEndIdx + 1].startMs - 2_000
    if (windowEndMs - windowStartMs < 15_000) return repairedCues

    const gapRefCues = refCues.filter((c) => c.startMs >= windowStartMs && c.endMs <= windowEndMs)
    if (gapRefCues.length < 5) return repairedCues

    // Split unoccupied reference cues in the gap into scene clusters separated by >=12s
    const clusters: SrtCue[][] = [[gapRefCues[0]]]
    for (let i = 1; i < gapRefCues.length; i++) {
      if (gapRefCues[i].startMs - gapRefCues[i - 1].endMs >= 12_000) {
        clusters.push([gapRefCues[i]])
      } else {
        clusters[clusters.length - 1].push(gapRefCues[i])
      }
    }

    const sceneSpanMs = Math.max(1000, sceneSlice[sceneSlice.length - 1].endMs - sceneSlice[0].startMs)
    let bestCluster: SrtCue[] | null = null
    let bestScore = Infinity

    for (const cluster of clusters) {
      if (cluster.length < 5) continue
      const countRatio = cluster.length / sceneCount
      const clusterSpanMs = Math.max(1000, cluster[cluster.length - 1].endMs - cluster[0].startMs)
      const spanRatio = clusterSpanMs / sceneSpanMs
      if (countRatio < 0.6 || countRatio > 1.6 || spanRatio < 0.6 || spanRatio > 1.6) continue

      const isIsolated = cluster[0].startMs - repairedCues[nextEndIdx].endMs >= 12_000
      const err = Math.abs(countRatio - 1) + Math.abs(spanRatio - 1) - (isIsolated ? 0.3 : 0)
      if (err < bestScore) {
        bestScore = err
        bestCluster = cluster
      }
    }

    if (!bestCluster) return repairedCues

    const swapSubPath = join(tempDir, 'swap_scene_in.srt')
    const swapRefPath = join(tempDir, 'swap_scene_ref.srt')
    const swapOutPath = join(tempDir, 'swap_scene_out.srt')
    fs.writeFileSync(swapSubPath, writeSrt(sceneSlice), 'utf-8')
    fs.writeFileSync(swapRefPath, writeSrt(bestCluster), 'utf-8')

    const res = await this.runSinglePass(swapRefPath, swapSubPath, swapOutPath, [
      '--max-offset-seconds',
      '300',
      '--no-fix-framerate'
    ])
    if (this.cancelled || res.code !== 0 || !fs.existsSync(swapOutPath)) {
      return repairedCues
    }

    const alignedScene = parseSrt(readSubtitleFile(swapOutPath))
    if (alignedScene.length !== sceneCount) return repairedCues

    const clusterStart = bestCluster[0].startMs
    const clusterEnd = bestCluster[bestCluster.length - 1].endMs
    if (
      alignedScene[0].startMs < repairedCues[nextEndIdx].endMs + 200 ||
      alignedScene[alignedScene.length - 1].endMs > repairedCues[nextEndIdx + 1].startMs - 200 ||
      alignedScene[0].startMs < clusterStart - 6_000 ||
      alignedScene[alignedScene.length - 1].endMs > clusterEnd + 6_000
    ) {
      return repairedCues
    }

    this.onLog(
      `[SPLIT-SWAP] Recovered swapped opening scene (${sceneCount} cues -> ${alignedScene[0].startMs >= 0 ? new Date(alignedScene[0].startMs).toISOString().slice(11, 19) : '00:00:00'}).`
    )
    const updated = [...repairedCues]
    for (let i = 0; i < sceneCount; i++) {
      updated[i] = { ...alignedScene[i], index: i + 1 }
    }
    return updated
  }
}
