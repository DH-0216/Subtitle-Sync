/**
 * Binary detection and media stream probing using ffmpeg.
 */
import { app } from 'electron'
import { join, dirname, resolve } from 'path'
import * as fs from 'fs'
import { spawn, ChildProcess, execFileSync } from 'child_process'
import { formatHms, SrtCue } from './srtTools'

export interface AudioTrackInfo {
  index: number
  codec: string
  language: string
  title: string
  channels: number
}

export interface SubtitleTrackInfo {
  index: number
  streamIndex: number
  codec: string
  language: string
  title: string
  isDefault: boolean
  isForced: boolean
  isText: boolean
}

export interface VideoSyncDetails {
  fps: number | null
  duration: string
  durationSec: number | null
  resolution: string
  audioCount: number
  subtitleCount: number
}

export function findBinary(name: string): string | null {
  const exeName = process.platform === 'win32' ? `${name}.exe` : name

  // Installed and portable builds run only the bundled engines: anywhere else could hold a planted program
  if (app.isPackaged) {
    const bundled = join(process.resourcesPath, 'bin', exeName)
    return fs.existsSync(bundled) ? bundled : null
  }

  // Dev mode: the workspace bin folder, then PATH
  const searchLocations = [join(app.getAppPath(), 'bin', exeName), join(__dirname, '../../bin', exeName)]
  const pathDirs = (process.env.PATH || '').split(process.platform === 'win32' ? ';' : ':')
  for (const dir of pathDirs) {
    if (dir.trim()) searchLocations.push(join(dir.trim(), exeName))
  }

  const found = searchLocations.find((loc) => fs.existsSync(loc))
  return found ? resolve(found) : null
}

/** A missing bundled engine must fail to start, never fall back to a bare name Windows would search for. */
function enginePath(name: string): string {
  return findBinary(name) || (app.isPackaged ? join(process.resourcesPath, 'bin', `${name}.exe`) : name)
}

export function getFfmpegPath(): string {
  return enginePath('ffmpeg')
}

export function getFfsubsyncPath(): string {
  return enginePath('ffsubsync')
}

// F9/F11: real containers only, so a manifest renamed .mp4/.mkv (DASH, HLS, concat) cannot make ffmpeg open other paths
export const INPUT_FORMAT_ARGS = [
  '-format_whitelist',
  'matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,avi,mpegts,mpeg,mpegvideo,flv,live_flv,asf,ogg'
]

/**
 * True when ffmpeg can open the file as one of the allowed containers; checked before ffsubsync reads it.
 * Throws when the check itself cannot run (ffmpeg missing, probe timed out).
 */
export async function isSupportedContainer(videoPath: string): Promise<boolean> {
  const out = await runProcessCapture(getFfmpegPath(), [...INPUT_FORMAT_ARGS, '-i', videoPath])
  return out.includes('Input #0')
}

export async function probeVideoFile(videoPath: string): Promise<{
  tracks: AudioTrackInfo[]
  subtitleTracks: SubtitleTrackInfo[]
  details: VideoSyncDetails
}> {
  if (!videoPath || !fs.existsSync(videoPath)) {
    return {
      tracks: [],
      subtitleTracks: [],
      details: {
        fps: null,
        duration: 'Unknown',
        durationSec: null,
        resolution: 'Unknown',
        audioCount: 0,
        subtitleCount: 0
      }
    }
  }

  try {
    const stderrOutput = await runProcessCapture(getFfmpegPath(), [...INPUT_FORMAT_ARGS, '-i', videoPath])
    return parseFfmpegStderr(stderrOutput)
  } catch (e) {
    console.warn('ffmpeg -i probe failed:', e)
  }

  return {
    tracks: [],
    subtitleTracks: [],
    details: {
      fps: null,
      duration: '',
      durationSec: null,
      resolution: '',
      audioCount: 0,
      subtitleCount: 0
    }
  }
}

function parseFfmpegStderr(stderr: string): {
  tracks: AudioTrackInfo[]
  subtitleTracks: SubtitleTrackInfo[]
  details: VideoSyncDetails
} {
  let fps: number | null = null
  let resolution = ''
  let durationStr = ''
  let durationSec: number | null = null
  const tracks: AudioTrackInfo[] = []
  const subtitleTracks: SubtitleTrackInfo[] = []

  // Extract duration: "Duration: 01:23:45.67"
  const durMatch = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}\.\d+)/)
  if (durMatch) {
    const hours = parseInt(durMatch[1], 10)
    const mins = parseInt(durMatch[2], 10)
    const secs = parseFloat(durMatch[3])
    durationSec = hours * 3600 + mins * 60 + secs
    durationStr = `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(Math.floor(secs)).padStart(2, '0')}`
  }

  // Extract video info
  const videoMatch = stderr.match(/Stream #\d+:\d+(?:\((.*?)\))?:\s*Video:.*?,.*?,\s*(\d{3,5}x\d{3,5}).*?,\s*([\d.]+)\s*fps/)
  if (videoMatch) {
    resolution = videoMatch[2]
    fps = parseFloat(videoMatch[3]) || null
  }

  // Extract audio streams: "Stream #0:1(eng): Audio: aac..."
  const audioRegex = /Stream\s*#\d+:(\d+)(.*?):\s*Audio:\s*([a-zA-Z0-9_]+).*?(?:,\s*(\d+)\s*channels|,\s*(stereo|mono|5\.1|7\.1))/g
  let match
  let audioIdx = 0
  while ((match = audioRegex.exec(stderr)) !== null) {
    const preColon = match[2] || ''
    const langMatch = preColon.match(/\(([^)]+)\)/)
    const rawLang = langMatch ? langMatch[1].split(/[,/]/)[0].trim() : 'und'
    const lang = ['default', 'forced', 'hearing'].includes(rawLang.toLowerCase()) ? 'und' : rawLang
    const codec = (match[3] || 'AAC').toUpperCase()
    let channels = 2
    if (match[4]) channels = parseInt(match[4], 10)
    else if (match[5] === 'mono') channels = 1
    else if (match[5] === 'stereo') channels = 2
    else if (match[5] === '5.1') channels = 6
    else if (match[5] === '7.1') channels = 8

    // Extract title if present in metadata
    const matchPos = match.index + match[0].length
    const nextStreamPos = stderr.indexOf('Stream #', matchPos)
    const block = stderr.slice(matchPos, nextStreamPos !== -1 ? nextStreamPos : matchPos + 500)
    const titleMatch = block.match(/(?:title|\bTITLE)\s*:\s*(.+?)(?:\r?\n|$)/)
    const title = titleMatch ? titleMatch[1].trim() : ''

    tracks.push({
      index: audioIdx++,
      codec,
      language: lang,
      title,
      channels
    })
  }

  // Extract subtitle streams: "Stream #0:2(eng): Subtitle: subrip (srt) (default)"
  const subRegex = /Stream\s*#\d+:(\d+)(.*?):\s*(?:Subtitle|Text):\s*([^\r\n]+)/g
  let subMatch
  let subIdx = 0
  while ((subMatch = subRegex.exec(stderr)) !== null) {
    const streamIndex = parseInt(subMatch[1], 10)
    const preColon = subMatch[2] || ''
    const rest = subMatch[3] || ''

    // Extract language from parenthesis in preColon or rest
    const langMatch = preColon.match(/\(([^)]+)\)/) || rest.match(/\(([^)]+)\)/)
    const rawLang = langMatch ? langMatch[1].split(/[,/]/)[0].trim() : 'und'
    const lang = ['default', 'forced', 'hearing'].includes(rawLang.toLowerCase()) ? 'und' : rawLang

    // Extract codec: first alphanumeric word from rest
    const codecMatch = rest.trim().match(/^([a-zA-Z0-9_-]+)/)
    const codec = (codecMatch ? codecMatch[1] : 'unknown').toLowerCase()

    const flags = (preColon + ' ' + rest).toLowerCase()
    const isDefault = flags.includes('default')
    const isForced = flags.includes('forced')

    // Find any "title : <text>" in metadata right after this stream before the next Stream line
    const matchPos = subMatch.index + subMatch[0].length
    const nextStreamPos = stderr.indexOf('Stream #', matchPos)
    const block = stderr.slice(matchPos, nextStreamPos !== -1 ? nextStreamPos : matchPos + 500)
    const titleMatch = block.match(/(?:title|\bTITLE)\s*:\s*(.+?)(?:\r?\n|$)/)
    const title = titleMatch ? titleMatch[1].trim() : ''

    const isBitmap = ['hdmv_pgs_subtitle', 'pgssub', 'dvd_subtitle', 'dvdsub', 'xsub', 'dvb_subtitle', 'dvbsub'].includes(codec)

    subtitleTracks.push({
      index: subIdx++,
      streamIndex,
      codec,
      language: lang,
      title,
      isDefault,
      isForced,
      isText: !isBitmap
    })
  }

  return {
    tracks,
    subtitleTracks,
    details: {
      fps,
      duration: durationStr,
      durationSec,
      resolution,
      audioCount: tracks.length,
      subtitleCount: subtitleTracks.length
    }
  }
}

const PROBE_TIMEOUT_MS = 30_000

/** Runs ffmpeg and resolves with its stderr; a probe that never ends is killed. */
function runProcessCapture(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const binDir = dirname(bin)
    const augmentedPath = [
      binDir,
      process.env.PATH || ''
    ].filter(Boolean).join(process.platform === 'win32' ? ';' : ':')

    const proc = spawn(bin, args, {
      windowsHide: true,
      cwd: binDir,
      env: {
        ...process.env,
        PATH: augmentedPath
      }
    })
    let stderr = ''
    const timer = setTimeout(() => {
      killProcessTree(proc)
      reject(new Error('Probing the video timed out.'))
    }, PROBE_TIMEOUT_MS)

    proc.stdout?.resume()
    proc.stderr?.on('data', (d) => (stderr += d.toString('utf-8')))

    proc.on('close', () => {
      clearTimeout(timer)
      resolve(stderr)
    })

    proc.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

export function detectSubtitleFps(subPath: string, textSample?: string): number {
  const name = (subPath.split(/[/\\]/).pop() || '').toLowerCase()

  if (name.includes('23.976') || name.includes('23.98')) return 23.976
  if (name.includes('29.97')) return 29.97
  if (name.includes('24fps') || name.includes('24.0fps')) return 24.0
  if (name.includes('25fps') || name.includes('25.0fps') || name.includes('25.000')) return 25.0
  if (/\bpal\b/.test(name)) return 25.0
  if (name.includes('ntsc')) return 23.976
  if (['hdtv', 'bluray', 'bdrip', 'web-dl', 'webrip', 'dvdrip', 'x264', 'x265', 'hevc'].some((t) => name.includes(t))) {
    return 23.976
  }

  if (textSample) {
    const lines = textSample.slice(0, 3000).toLowerCase()
    const m = lines.match(/(?:fps|framerate|frame\s*rate)\s*[:=]?\s*(23\.976|23\.98|24(?:\.0+)?|25(?:\.0+)?|29\.97|30|50|60)\b/)
    if (m) {
      const val = parseFloat(m[1])
      return val === 23.98 ? 23.976 : val
    }
  }

  return 23.976
}

export function getReleaseTypeAndCut(filePath: string): { source: string; cuts: string[]; tag: string } {
  if (!filePath) return { source: '', cuts: [], tag: '' }
  const name = (filePath.split(/[/\\]/).pop() || '').toLowerCase()
  let source = ''

  if (['bluray', 'bdrip', 'brrip', 'blu-ray'].some((k) => name.includes(k))) {
    source = 'BluRay'
  } else if (name.includes('hdtv')) {
    source = 'HDTV'
  } else if (['web-dl', 'webrip', 'web'].some((k) => name.includes(k))) {
    source = 'WEB'
  } else if (['dvdrip', 'dvd'].some((k) => name.includes(k))) {
    source = 'DVD'
  }

  const cuts: string[] = []
  if (name.includes('extended')) cuts.push('Extended')
  if (name.includes('director')) cuts.push("Director's Cut")
  if (name.includes('unrated')) cuts.push('Unrated')
  if (name.includes('theatrical')) cuts.push('Theatrical')
  if (name.includes('repack')) cuts.push('Repack')

  const labelParts: string[] = []
  if (source) labelParts.push(source)
  if (cuts.length > 0) labelParts.push(...cuts)

  return { source, cuts, tag: labelParts.join(' ') }
}

export function getSubtitleSyncDetails(subPath: string, cues: SrtCue[], content: string) {
  const fps = detectSubtitleFps(subPath, content)
  const { source, cuts, tag } = getReleaseTypeAndCut(subPath)
  let span = ''
  if (cues.length > 0) {
    const startStr = formatHms(cues[0].startMs)
    const endStr = formatHms(cues[cues.length - 1].endMs)
    span = `${startStr} - ${endStr}`
  }
  return {
    fps,
    source,
    cuts,
    tag,
    lines: cues.length,
    span
  }
}

/** Absolute path of a Windows tool: a bare name is looked up in the current directory first. */
export function system32(exe: string): string {
  return join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe)
}

/**
 * Forcibly kill a process and its entire child process tree (on Windows using taskkill /T /F).
 * Ensures that spawned tools like ffmpeg, ffsubsync, whisper, and their child processes
 * terminate immediately and release all file / pipe handles.
 */
export function killProcessTree(proc: ChildProcess | null | undefined): void {
  if (!proc) return
  const pid = proc.pid
  if (pid) {
    if (process.platform === 'win32') {
      try {
        execFileSync(system32('taskkill.exe'), ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      } catch {}
    } else {
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        try {
          proc.kill('SIGKILL')
        } catch {}
      }
    }
  }
  try {
    proc.kill()
  } catch {}
}
