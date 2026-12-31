import * as fs from 'fs'
import * as path from 'path'

/**
 * Pure TypeScript SRT parser, formatter, and timestamp manipulation tools.
 * Zero external dependencies.
 */

export interface SrtCue {
  index: number
  startMs: number
  endMs: number
  text: string
}

/**
 * Reads a subtitle file from disk, transparently decoding UTF-8 (with or without BOM),
 * UTF-16 LE (FF FE), and UTF-16 BE (FE FF) into a clean UTF-8 JS string.
 */
export function readSubtitleFile(filePath: string): string {
  const buf = fs.readFileSync(filePath)
  if (buf.length >= 2) {
    if (buf[0] === 0xff && buf[1] === 0xfe) {
      return buf.subarray(2).toString('utf16le').replace(/^\uFEFF/, '')
    }
    if (buf[0] === 0xfe && buf[1] === 0xff) {
      const swapped = Buffer.from(buf.subarray(2))
      swapped.swap16()
      return swapped.toString('utf16le').replace(/^\uFEFF/, '')
    }
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      return buf.subarray(3).toString('utf8').replace(/^\uFEFF/, '')
    }
  }
  if (buf.length >= 4 && buf[0] !== 0 && buf[1] === 0 && buf[2] !== 0 && buf[3] === 0) {
    return buf.toString('utf16le').replace(/^\uFEFF/, '')
  }
  return decodeUtf8OrLegacy(buf).replace(/^\uFEFF/, '')
}

/**
 * Strict UTF-8 first; files saved in an old Windows codepage (common for downloaded subtitles)
 * are not valid UTF-8 and would otherwise turn every accented letter into U+FFFD.
 */
export function decodeUtf8OrLegacy(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    // shortcut: always Western European (windows-1252); Cyrillic/Arabic/Greek files need codepage detection (e.g. chardet) to decode correctly
    return new TextDecoder('windows-1252').decode(buf)
  }
}

/**
 * Converts ASS/SSA [Events] Dialogue lines into SRT text so the cue parser can read them.
 * Returns the input unchanged when it is not ASS/SSA.
 */
export function assToSrtText(content: string): string {
  if (!/^\s*\[Script Info\]/im.test(content) || !/^Dialogue:/m.test(content)) return content

  const assTime = (t: string): number | null => {
    const m = t.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})[.:](\d{1,3})$/)
    if (!m) return null
    const frac = parseInt(m[4].padEnd(3, '0').slice(0, 3), 10)
    return parseInt(m[1], 10) * 3600000 + parseInt(m[2], 10) * 60000 + parseInt(m[3], 10) * 1000 + frac
  }

  let fields = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text']
  let inEvents = false
  const cues: SrtCue[] = []
  for (const rawLine of content.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trim()
    if (/^\[.*\]$/.test(line)) {
      inEvents = line.toLowerCase() === '[events]'
      continue
    }
    if (!inEvents) continue
    if (/^Format:/i.test(line)) {
      fields = line.slice(7).split(',').map((f) => f.trim().toLowerCase())
      continue
    }
    if (!/^Dialogue:/i.test(line)) continue

    // Text is the last field and may itself contain commas
    const parts = line.slice(9).split(',')
    const head = parts.slice(0, fields.length - 1).map((p) => p.trim())
    const textRaw = parts.slice(fields.length - 1).join(',')
    const startMs = assTime(head[fields.indexOf('start')] ?? '')
    const endMs = assTime(head[fields.indexOf('end')] ?? '')
    if (startMs === null || endMs === null) continue
    const text = textRaw
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\[Nn]/g, '\n')
      .replace(/\\h/g, ' ')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join('\n')
    if (!text) continue
    cues.push({ index: cues.length + 1, startMs, endMs, text })
  }
  cues.sort((a, b) => a.startMs - b.startMs)
  return writeSrt(cues)
}

export function parseSrtTimestamp(ts: string): number | null {
  // Hours are optional: WebVTT allows "mm:ss.ttt"
  const match = ts.trim().match(/(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/)
  if (!match) return null

  const hours = parseInt(match[1] ?? '0', 10)
  const minutes = parseInt(match[2], 10)
  const seconds = parseInt(match[3], 10)
  const ms = parseInt(match[4].padEnd(3, '0').slice(0, 3), 10)

  return hours * 3600000 + minutes * 60000 + seconds * 1000 + ms
}

export function formatSrtTimestamp(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms))
  const hours = Math.floor(safeMs / 3600000)
  const minutes = Math.floor((safeMs % 3600000) / 60000)
  const seconds = Math.floor((safeMs % 60000) / 1000)
  const remainderMs = safeMs % 1000

  const h = String(hours).padStart(2, '0')
  const m = String(minutes).padStart(2, '0')
  const s = String(seconds).padStart(2, '0')
  const milli = String(remainderMs).padStart(3, '0')

  return `${h}:${m}:${s},${milli}`
}

export function formatHms(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms))
  const hours = Math.floor(safeMs / 3600000)
  const minutes = Math.floor((safeMs % 3600000) / 60000)
  const seconds = Math.floor((safeMs % 60000) / 1000)

  const h = String(hours).padStart(2, '0')
  const m = String(minutes).padStart(2, '0')
  const s = String(seconds).padStart(2, '0')

  return `${h}:${m}:${s}`
}

export function parseSrt(content: string): SrtCue[] {
  // Normalize newlines and strip BOM
  const clean = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const blocks = clean.split(/\n\n+/)
  const cues: SrtCue[] = []

  let idx = 1
  for (const block of blocks) {
    const lines = block.trim().split('\n')
    if (lines.length < 2) continue

    let timeLine = ''
    let textStartIndex = 1

    if (lines[0].includes('-->')) {
      timeLine = lines[0]
      textStartIndex = 1
    } else if (lines.length >= 2 && lines[1].includes('-->')) {
      timeLine = lines[1]
      textStartIndex = 2
    } else {
      continue
    }

    const parts = timeLine.split('-->')
    if (parts.length !== 2) continue

    const startMs = parseSrtTimestamp(parts[0])
    const endMs = parseSrtTimestamp(parts[1])

    if (startMs === null || endMs === null) continue

    const text = lines.slice(textStartIndex).join('\n').trim()
    if (!text) continue

    cues.push({
      index: idx++,
      startMs,
      endMs,
      text
    })
  }

  // A cue that ends before it starts is a typo; sync tools drop it, so give it up to 2s (never past the next cue)
  cues.forEach((c, i) => {
    if (c.endMs > c.startMs) return
    const next = cues[i + 1]?.startMs ?? Infinity
    c.endMs = next > c.startMs ? Math.min(c.startMs + 2000, next) : c.startMs + 2000
  })

  return cues
}

export function writeSrt(cues: SrtCue[]): string {
  const output: string[] = []
  cues.forEach((cue, i) => {
    output.push(String(i + 1))
    output.push(`${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}`)
    output.push(cue.text)
    output.push('')
  })
  return output.join('\n')
}

/**
 * Cleans SDH (Subtitles for the Deaf and Hard-of-Hearing) sound descriptions from cues.
 * - Strips bracketed sound descriptions: [music plays], [engine revving], [sighs], [screams], etc.
 * - Strips parenthesized sound descriptions: (sighs), (screaming), (laughs), (engine roaring), etc.
 * - Strips music notes / tags: ♪, ♫, ♪♪, etc.
 * - Discards cues that contain ONLY sound effects / music with no spoken dialogue.
 * - Cleans in-line sound tags while preserving spoken character dialogue.
 * - Re-indexes the remaining dialogue cues sequentially (1, 2, 3...).
 */
export function cleanSdhFromCues(cues: SrtCue[]): SrtCue[] {
  if (!cues || cues.length === 0) return cues

  const cleanedCues: SrtCue[] = []
  // Matches parenthesized sound effects & technical directions across all SDH / CC formats
  const PAREN_SOUND_REGEX = /\((?:[^)]*?(?:music|song|theme|melody|plays?|playing|sing(?:s|ing)?|sighs?|screams?|screaming|laughs?|laughter|chuckles?|groans?|groaning|crying|sobs?|sobbing|applause|cheer(?:s|ing)?|gasp(?:s|ing)?|snickers?|snorts?|cough(?:s|ing)?|whimpers?|shouts?|whispers?|whispering|panting|gulps?|growls?|grunts?|roars?|barking|engine(?:\s+\w+)?|sirens?|door(?:\s+\w+)?|gunshots?|gunfire|explosion|footsteps?|alarm(?:\s+\w+)?|phone(?:\s+\w+)?|buzzing|ringing|static|bell(?:\s+\w+)?|thunder|rain|wind|creak(?:s|ing)?|thud|clatter|rattle|screech(?:es|ing)?|chimes?|whistle|beep(?:s|ing)?|indistinct(?:\s+\w+)?|inaudible|muffled|speaking\s+\w+|speaks\s+\w+|on\s+radio|over\s+radio|over\s+phone|voiceover|v\.o\.|o\.s\.)[^)]*)\)/gi
  // Speaker labels like (JOHN) or (MAN ON TV): case-sensitive, or every bracketed line would match
  const PAREN_CAPS_REGEX = /\([A-Z\s,.'!?-]{3,}\)/g

  for (const cue of cues) {
    let text = cue.text

    // 1. Remove bracketed content [anything] (Industry standard for SDH / CC in Netflix, Max, Disney+, Prime, Blu-ray)
    text = text.replace(/\[[^\]]*\]/g, '')

    // 2. Remove curly brackets {anything} (Used by some converters & Aegisub)
    text = text.replace(/\{[^}]*\}/g, '')

    // 3. Remove parenthesized sound descriptions and technical directions
    text = text.replace(PAREN_SOUND_REGEX, '').replace(PAREN_CAPS_REGEX, '')

    // 4. Remove music note symbols ('#' is a lyric marker in older files, but keep it before a number: "#1")
    text = text.replace(/[♪♫♩♬]|#(?!\d)/g, '')

    // 5. Clean residual HTML styling tags (<font>, <i>, <b>, <u>)
    text = text.replace(/<\/?[a-z0-9]+[^>]*>/gi, '')

    // 6. Clean up leading/trailing dashes and whitespace on lines
    const lines = text
      .split('\n')
      .map((l) => l.trim().replace(/^[-–—]\s*/, '').trim())
      .filter((l) => l.length > 0 && l !== '-')

    const cleanedText = lines.join('\n').trim()

    // 7. Check if any actual spoken dialogue characters remain (letters or digits of any script)
    const hasSpokenContent = /[\p{L}\p{N}]/u.test(cleanedText)

    if (hasSpokenContent && cleanedText.length > 0) {
      cleanedCues.push({
        ...cue,
        text: cleanedText
      })
    }
  }

  // Re-index remaining clean dialogue cues
  return cleanedCues.map((c, i) => ({
    ...c,
    index: i + 1
  }))
}

const SINHALA_LEADING_DEP_RE = /(^|[\s"'(\[{«“‘.,!?;:—–-])[\u0D82\u0D83\u0DCA-\u0DDF\u0DF2\u0DF3]+/
const SINHALA_ARCHAIC_RE = /[\u0D8E-\u0D90\u0DF2-\u0DF4]/
const SINHALA_BAD_HALANT_COMBO_RE = /\u0DCA[\u0DCA\u0DCF-\u0DDF\u0DF2\u0DF3]/
const SINHALA_DECOMPOSED_VOWELS_RE = /\u0DD9\u0DCF|\u0DD9\u0DCA|\u0DD9\u0DDF|\u0DDC\u0DCA/g
const SINHALA_STACKED_VOWEL_SIGN_RE = /[\u0DCF-\u0DDF]{2,}/

function isDisallowedSinhalaLineChar(ch: string): boolean {
  return /[\p{L}\p{M}]/u.test(ch) && !/[\p{Script=Sinhala}\p{Script=Latin}]/u.test(ch)
}

/**
 * Returns true when a Sinhala subtitle line contains foreign-script characters
 * (e.g. Georgian, Hebrew, Cyrillic, Greek, Khmer, Arabic, Indic) or broken/orphaned
 * Sinhala vowel signs that render as unknown glyphs in video players.
 */
export function hasInvalidSinhalaScript(text: string): boolean {
  if (!text) return false
  for (const ch of text) {
    if (isDisallowedSinhalaLineChar(ch)) return true
  }
  if (
    SINHALA_LEADING_DEP_RE.test(text) ||
    SINHALA_ARCHAIC_RE.test(text) ||
    SINHALA_BAD_HALANT_COMBO_RE.test(text)
  ) {
    return true
  }
  const normalized = text.replace(SINHALA_DECOMPOSED_VOWELS_RE, '')
  return SINHALA_STACKED_VOWEL_SIGN_RE.test(normalized)
}

/**
 * Cleans accidental rogue foreign Unicode scripts (Georgian, Hebrew, Cyrillic, Greek,
 * Khmer, Ethiopic, Thaana, Arabic, Devanagari, Telugu, Tamil, etc.) and orphaned
 * Sinhala vowel signs that models occasionally emit.
 * Sinhala Unicode range (\u0D80-\u0DFF), ZWJ/ZWNJ, and ASCII/Latin punctuation are preserved.
 */
export function sanitizeSinhalaScript(text: string): string {
  const trimmedStart = text.trimStart()
  const hadLeadingForeign = trimmedStart.length > 0 && isDisallowedSinhalaLineChar(trimmedStart[0])
  let cleaned = ''
  for (const ch of text) {
    if (!isDisallowedSinhalaLineChar(ch)) {
      cleaned += ch
    }
  }
  // Remove archaic Sinhala signs that commonly render as missing-glyph boxes in players
  cleaned = cleaned.replace(/[\u0D8E-\u0D90\u0DF2-\u0DF4]/g, '')
  // Strip orphaned leading dependent signs / virama with no preceding consonant
  cleaned = cleaned.replace(new RegExp(SINHALA_LEADING_DEP_RE.source, 'g'), '$1')
  // Strip invalid halant + vowel-sign collisions (keep only valid first virama)
  cleaned = cleaned.replace(/\u0DCA([\u0DCA\u0DCF-\u0DDF])+/g, '\u0DCA')
  // Collapse duplicate identical dependent vowel signs (e.g. "ණුු" -> "ණු")
  cleaned = cleaned.replace(/([\u0DCF-\u0DDF])\1+/g, '$1')
  if (hadLeadingForeign) {
    cleaned = cleaned.replace(/^[!?,;:\s]+/, '')
  }
  return cleaned.replace(/[ \t]{2,}/g, ' ').trim()
}

export function cleanAndSortCues(cues: SrtCue[]): SrtCue[] {
  if (!cues || cues.length === 0) return []

  // Clamp slight negative offsets (e.g. from ffsubsync shifts) to 0, and filter out dead cues
  // Overlaps are left alone: they are usually intended (a sign caption on top while people talk),
  // and trimming them cut such cues short or pushed simultaneous lines late
  return cues
    .map((c) => ({
      ...c,
      startMs: Math.max(0, c.startMs)
    }))
    .filter((c) => c.endMs > 0 && c.endMs > c.startMs && c.text.trim().length > 0)
    .sort((a, b) => a.startMs - b.startMs)
    .map((c, i) => ({ ...c, index: i + 1 }))
}

/**
 * Sanitizes an SRT file directly on disk:
 * - Drops negative timestamp cues (< 0 ms)
 * - Keeps overlapping cues as they are (often intended)
 * - Drops cues whose end is not after their start
 * - Writes clean, sorted, sequentially re-indexed SRT
 */
export function sanitizeOutputSrt(filePath: string): boolean {
  if (!fs.existsSync(filePath) || !filePath.toLowerCase().endsWith('.srt')) {
    return false
  }
  try {
    const content = readSubtitleFile(filePath)
    const rawCues = parseSrt(content)
    if (!rawCues || rawCues.length === 0) return false

    const cleaned = cleanAndSortCues(rawCues)
    if (cleaned.length === 0) return false

    const newContent = writeSrt(cleaned)
    fs.writeFileSync(filePath, newContent, 'utf-8')
    return true
  } catch (err) {
    console.warn(`[SRT] Failed to sanitize output SRT (${filePath}):`, err)
    return false
  }
}

/**
 * True when tagged Split output moved cues in constant-offset segments (as --no-fix-framerate should).
 * ffsubsync's split search can still re-scale speed; then offsets creep from cue to cue and the
 * output stacks dialogue (e.g. hundreds of cues squeezed into the last minutes).
 */
export function hasSteadySegmentOffsets(anchorCues: SrtCue[], taggedOutCues: SrtCue[]): boolean {
  const offsets = new Map<number, number>()
  for (const c of taggedOutCues) {
    const m = c.text.match(/^\[#(\d+)\]/)
    const idx = m ? parseInt(m[1], 10) : -1
    if (idx >= 0 && idx < anchorCues.length) offsets.set(idx, c.startMs - anchorCues[idx].startMs)
  }
  let pairs = 0
  let steady = 0
  for (const [idx, off] of offsets) {
    const next = offsets.get(idx + 1)
    if (next === undefined) continue
    pairs++
    if (Math.abs(next - off) <= 50) steady++
  }
  return pairs < 10 || steady / pairs >= 0.5
}

/**
 * Tags each cue's text with its Pass-1 index `[#idx]` so Split Sync output
 * (which ffsubsync sorts by timestamp) can be mapped back to exact original cue order.
 */
export function tagSrtCuesForSplit(cues: SrtCue[]): SrtCue[] {
  return cues.map((c, idx) => ({
    ...c,
    index: idx + 1,
    text: `[#${idx}] ${c.text}`
  }))
}

/**
 * Restores original chronological order from tagged Split Sync output and repairs
 * any out-of-order / jumped cues (e.g. unmatched intro recaps or outros shifted
 * backwards/forwards into the episode) using O(N log N) Weighted Cue-Level LNDS.
 *
 * Small runs (< 50 cues) whose offset jumped > 10s away from an adjacent large Act
 * (>= 50 cues) are downweighted so a jumped outro/recap cannot steal cues from a
 * real Act, while real cuts between large Acts never discard an entire Act.
 */
export function repairSplitOutputWithTags(
  pass1Cues: SrtCue[],
  pass2RawCues: SrtCue[]
): { cues: SrtCue[]; fixedCount: number } {
  if (pass1Cues.length === 0 || pass2RawCues.length === 0) {
    return { cues: pass2RawCues, fixedCount: 0 }
  }

  const restored: (SrtCue | null)[] = new Array(pass1Cues.length).fill(null)
  for (const c of pass2RawCues) {
    const m = c.text.match(/^\[#(\d+)\]\s*([\s\S]*)$/)
    if (!m) continue
    const idx = parseInt(m[1], 10)
    if (idx >= 0 && idx < pass1Cues.length) {
      restored[idx] = {
        index: idx + 1,
        startMs: c.startMs,
        endMs: c.endMs,
        text: pass1Cues[idx].text
      }
    }
  }

  // Keep every input cue in entries (even if ffsubsync dropped it, e.g. < 0s) so no valid dialogue disappears
  const entries: { p1: SrtCue; p2: SrtCue; missing: boolean }[] = pass1Cues.map((p1, i) => {
    const p2 = restored[i]
    return p2
      ? { p1, p2, missing: false }
      : { p1, p2: p1, missing: true }
  })
  const n = entries.length
  if (entries.every((e) => e.missing)) {
    return { cues: pass2RawCues, fixedCount: 0 }
  }

  // 1. Group non-missing cues sharing a similar offset (+/-2500ms) into runs; missing cues in between
  //    (e.g. lyrics/banners left out of Pass 2) don't split a run, since the offset already tells the scene.
  interface OffsetRun {
    startIdx: number
    endIdx: number
    count: number
    offset: number
  }
  const runs: OffsetRun[] = []
  for (let i = 0; i < n; i++) {
    if (entries[i].missing) continue
    const off = entries[i].p2.startMs - entries[i].p1.startMs
    const prevRun = runs[runs.length - 1]
    if (prevRun && Math.abs(off - prevRun.offset) <= 2500) {
      prevRun.endIdx = i
      prevRun.count++
    } else {
      runs.push({ startIdx: i, endIdx: i, count: 1, offset: off })
    }
  }

  // 1b. Snap scene-boundary bleeds: when a >15s offset jump splits inside tight (<5s) dialogue
  // within <=5 cues of a true >=12s scene gap, exclude those bled edge cues so Step 3 snaps them
  // back to their own side of the scene gap.
  const excluded = new Set<number>()
  for (let r = 0; r < runs.length - 1; r++) {
    const left = runs[r]
    const right = runs[r + 1]
    if (left.count < 8 || right.count < 8) continue
    if (Math.abs(right.offset - left.offset) <= 15_000) continue

    const splitGapMs = entries[right.startIdx].p1.startMs - entries[left.endIdx].p1.endMs
    if (splitGapMs >= 5_000) continue

    let snapped = false
    for (let k = 1; k <= 5 && left.count - k >= 5; k++) {
      const boundaryIdx = left.endIdx - k
      const candidateGap = entries[boundaryIdx + 1].p1.startMs - entries[boundaryIdx].p1.endMs
      if (candidateGap >= 12_000 && candidateGap >= splitGapMs * 3) {
        for (let idx = boundaryIdx + 1; idx <= left.endIdx; idx++) {
          excluded.add(idx)
        }
        left.endIdx = boundaryIdx
        left.count -= k
        snapped = true
        break
      }
    }
    if (snapped) continue

    for (let k = 1; k <= 5 && right.count - k >= 5; k++) {
      const boundaryIdx = right.startIdx + k
      const candidateGap = entries[boundaryIdx].p1.startMs - entries[boundaryIdx - 1].p1.endMs
      if (candidateGap >= 12_000 && candidateGap >= splitGapMs * 3) {
        for (let idx = right.startIdx; idx < boundaryIdx; idx++) {
          excluded.add(idx)
        }
        right.startIdx = boundaryIdx
        right.count -= k
        break
      }
    }
  }

  // Identify major Acts (>= 35 cues; fallback to the single largest run if >= 15 cues)
  let majorRuns = runs.filter((r) => r.count >= 35)
  if (majorRuns.length === 0 && runs.length > 0) {
    const largest = runs.reduce((best, cur) => (cur.count > best.count ? cur : best), runs[0])
    if (largest.count >= 15) {
      majorRuns = [largest]
    }
  }

  // 1c. Exclude false outlier runs that jumped away from the nearest major Act or collided with a larger run
  // (e.g. unmatched intro recaps jumping forward into the episode, outro credits jumping backwards,
  // or small segments jumping into an earlier/later scene).
  const runsBySize = runs.map((run, idx) => ({ run, idx })).sort((a, b) => b.run.count - a.run.count || a.idx - b.idx)
  const excludedRuns = new Set<number>()
  const openingSceneCandidates: number[] = []

  if (majorRuns.length > 0) {
    for (const { run, idx: r } of runsBySize) {
      let nearestMajor = majorRuns[0]
      let minDist = Infinity
      for (const m of majorRuns) {
        if (m === run) continue
        const dist =
          run.endIdx < m.startIdx
            ? m.startIdx - run.endIdx
            : run.startIdx > m.endIdx
            ? run.startIdx - m.endIdx
            : 0
        if (dist < minDist) {
          minDist = dist
          nearestMajor = m
        }
      }

      if (run.count >= nearestMajor.count) continue

      const collidesWithMajor =
        (run.endIdx < nearestMajor.startIdx &&
          entries[run.endIdx].p2.startMs > entries[nearestMajor.startIdx].p2.startMs) ||
        (run.startIdx > nearestMajor.endIdx &&
          entries[run.startIdx].p2.startMs < entries[nearestMajor.endIdx].p2.startMs)

      // Also detect collisions against any larger non-excluded run (>= 15 cues) when run < 35 cues
      let collidingLarger: OffsetRun | null = null
      if (run.count < 35) {
        for (let o = 0; o < runs.length; o++) {
          if (o === r || excludedRuns.has(o)) continue
          const other = runs[o]
          if (other.count < 15 || other.count <= run.count) continue
          const collides =
            (run.endIdx < other.startIdx && entries[run.endIdx].p2.startMs > entries[other.startIdx].p2.startMs) ||
            (run.startIdx > other.endIdx && entries[run.startIdx].p2.startMs < entries[other.endIdx].p2.startMs)
          if (collides && Math.abs(run.offset - other.offset) > 12_000) {
            collidingLarger = other
            break
          }
        }
      }

      const isFirst = r === 0
      const isLast = r === runs.length - 1
      const isBoundary = isFirst || isLast
      if (!collidesWithMajor && !collidingLarger) {
        if (run.count >= 35) continue
        if (!isBoundary && run.count >= 15) continue
        if (isBoundary && run.count >= 25) continue
      } else if (run.count >= 60) {
        continue
      }

      const refRun = collidingLarger || nearestMajor
      const offDiff = run.offset - refRun.offset
      const jumpThreshold = run.count < 15 ? 12_000 : 25_000
      if (!collidingLarger && Math.abs(offDiff) <= jumpThreshold) continue

      const shouldExclude =
        collidesWithMajor ||
        Boolean(collidingLarger) ||
        run.count < 15 ||
        (isFirst && offDiff > jumpThreshold) ||
        (isLast && offDiff < -jumpThreshold) ||
        minDist > 5

      // A cold-open scene (before the intro) is a short run that legitimately needs its own, earlier
      // shift when the other cut has no recap/intro before it. Runs about to be excluded that moved earlier
      // without colliding are decided after all other runs (below); jumped recaps/credits collide.
      if (shouldExclude && run.count >= 5 && offDiff < 0 && !collidesWithMajor && !collidingLarger) {
        openingSceneCandidates.push(r)
        continue
      }

      if (shouldExclude) {
        excludedRuns.add(r)
        for (let i = run.startIdx; i <= run.endIdx; i++) {
          excluded.add(i)
        }
      }
    }

    // Keep a candidate only if it is the opening scene: every earlier run is tiny (< 5 cues) or excluded
    for (const r of openingSceneCandidates.sort((a, b) => a - b)) {
      const isOpeningScene = runs.slice(0, r).every((earlier, e) => earlier.count < 5 || excludedRuns.has(e))
      if (!isOpeningScene) {
        excludedRuns.add(r)
        for (let i = runs[r].startIdx; i <= runs[r].endIdx; i++) {
          excluded.add(i)
        }
      }
    }
  }

  // 2. O(N log N) LNDS over non-missing, non-excluded cue startMs via coordinate-compressed Fenwick tree
  const presentStarts = entries
    .filter((e, idx) => !e.missing && !excluded.has(idx))
    .map((e) => e.p2.startMs)
  if (presentStarts.length === 0) {
    return { cues: pass2RawCues, fixedCount: 0 }
  }
  const sortedStarts = Array.from(new Set(presentStarts)).sort((a, b) => a - b)
  const rankMap = new Map<number, number>(sortedStarts.map((v, idx) => [v, idx + 1]))
  const bitVal = new Array<number>(sortedStarts.length + 1).fill(0)
  const bitIdx = new Array<number>(sortedStarts.length + 1).fill(-1)
  const prev = new Array<number>(n).fill(-1)

  const query = (r: number): [number, number] => {
    let bestV = 0
    let bestI = -1
    for (; r > 0; r -= r & -r) {
      if (bitVal[r] > bestV) {
        bestV = bitVal[r]
        bestI = bitIdx[r]
      }
    }
    return [bestV, bestI]
  }
  const update = (r: number, val: number, idx: number) => {
    for (; r < bitVal.length; r += r & -r) {
      if (val > bitVal[r]) {
        bitVal[r] = val
        bitIdx[r] = idx
      }
    }
  }

  let globalBestV = 0
  let globalBestI = -1
  for (let i = 0; i < n; i++) {
    if (entries[i].missing || excluded.has(i)) continue
    const r = rankMap.get(entries[i].p2.startMs)!
    const [bestPrevV, bestPrevI] = query(r)
    const curV = bestPrevV + 1
    prev[i] = bestPrevI
    update(r, curV, i)
    if (curV > globalBestV) {
      globalBestV = curV
      globalBestI = i
    }
  }

  const keep = new Set<number>()
  for (let cur = globalBestI; cur !== -1; cur = prev[cur]) {
    keep.add(cur)
  }

  // 2b. Evict fragmented remnant cues from runs mostly rejected by LNDS (e.g. tail 2-3 cues of a collided jump)
  for (let r = 0; r < runs.length; r++) {
    if (excludedRuns.has(r)) continue
    const run = runs[r]
    if (run.count >= 35) continue
    let keptInRun = 0
    for (let i = run.startIdx; i <= run.endIdx; i++) {
      if (keep.has(i)) keptInRun++
    }
    if (keptInRun > 0 && keptInRun < run.count && keptInRun < Math.max(4, Math.ceil(run.count * 0.45))) {
      let prevK = run.startIdx - 1
      while (prevK >= 0 && !keep.has(prevK)) prevK--
      let nextK = run.endIdx + 1
      while (nextK < n && !keep.has(nextK)) nextK++
      const prevDiff = prevK >= 0 ? Math.abs(run.offset - (entries[prevK].p2.startMs - entries[prevK].p1.startMs)) : Infinity
      const nextDiff = nextK < n ? Math.abs(run.offset - (entries[nextK].p2.startMs - entries[nextK].p1.startMs)) : Infinity
      if (Math.min(prevDiff, nextDiff) > 12_000) {
        for (let i = run.startIdx; i <= run.endIdx; i++) {
          keep.delete(i)
        }
      }
    }
  }

  // 3. Repair non-kept (and Pass-2-dropped) cues using the scene-aware closer kept neighbor's offset
  const out: (SrtCue | null)[] = entries.map((e, idx) =>
    e.missing ? null : { ...e.p2, index: idx + 1 }
  )
  let fixedCount = 0
  let lastKeptOrRepairedStart = 0

  for (let i = 0; i < n; i++) {
    if (keep.has(i)) {
      lastKeptOrRepairedStart = out[i]!.startMs
      continue
    }

    let prevIdx = i - 1
    while (prevIdx >= 0 && !keep.has(prevIdx)) prevIdx--
    let nextIdx = i + 1
    while (nextIdx < n && !keep.has(nextIdx)) nextIdx++

    let anchorOffset = 0
    if (prevIdx >= 0 && nextIdx < n) {
      const gapToPrev = entries[i].p1.startMs - entries[prevIdx].p1.endMs
      const gapToNext = entries[nextIdx].p1.startMs - entries[i].p1.endMs
      let chosen: number
      if (gapToPrev >= 12_000 && gapToNext < 5_000) {
        chosen = nextIdx
      } else if (gapToNext >= 12_000 && gapToPrev < 5_000) {
        chosen = prevIdx
      } else {
        const distP = Math.abs(entries[i].p1.startMs - entries[prevIdx].p1.startMs)
        const distN = Math.abs(entries[nextIdx].p1.startMs - entries[i].p1.startMs)
        chosen = distP <= distN ? prevIdx : nextIdx
      }
      anchorOffset = entries[chosen].p2.startMs - entries[chosen].p1.startMs
    } else if (prevIdx >= 0) {
      anchorOffset = entries[prevIdx].p2.startMs - entries[prevIdx].p1.startMs
    } else if (nextIdx < n) {
      anchorOffset = entries[nextIdx].p2.startMs - entries[nextIdx].p1.startMs
    }

    const dur = Math.max(500, entries[i].p1.endMs - entries[i].p1.startMs)
    const rawStartMs = Math.round(entries[i].p1.startMs + anchorOffset)

    // Only omit a cue that Pass 2 dropped when its anchored end time truly lies before 00:00:00 (e.g. pre-episode recap)
    if (entries[i].missing && rawStartMs + dur <= 0) {
      continue
    }

    let startMs = Math.max(0, rawStartMs)
    if (i > 0) {
      startMs = Math.max(startMs, lastKeptOrRepairedStart)
    }
    let endMs = startMs + dur
    if (nextIdx < n) {
      const ceiling = entries[nextIdx].p2.startMs
      startMs = Math.min(startMs, ceiling)
      endMs = startMs + dur
      // Keep endMs before kept nextIdx so cleanAndSortCues never pushes valid synced dialogue late
      if (ceiling - startMs >= 450 && endMs > ceiling - 50) {
        endMs = ceiling - 50
      }
    }

    out[i] = {
      index: 0,
      startMs,
      endMs: Math.max(startMs + 1, endMs),
      text: entries[i].p1.text
    }
    lastKeptOrRepairedStart = startMs
    fixedCount++
  }

  const finalCues = out
    .filter((c): c is SrtCue => c !== null)
    .map((c, idx) => ({ ...c, index: idx + 1 }))

  return { cues: finalCues, fixedCount }
}

/**
 * Removes runaway hallucination loops where Whisper repeats dialogue
 * due to background music, ambient sound, or 30-second window context carryover.
 */
export function removeHallucinationLoops(cues: SrtCue[]): SrtCue[] {
  if (!cues || cues.length === 0) return cues

  const normalize = (text: string) =>
    text.trim().toLowerCase().replace(/['".,!?;:\s\-_()[\]]/g, '')

  // Pass 1: Remove immediate consecutive duplicates.
  // Multi-word phrases (>= 2 words or > 6 chars) should never repeat identically immediately after.
  // Short single words ("Yes", "No") are allowed at most 2 consecutive repeats.
  const pass1: SrtCue[] = []
  let prevNorm = ''
  let consecutiveCount = 0

  for (const c of cues) {
    const norm = normalize(c.text)
    if (!norm) continue

    if (norm === prevNorm) {
      consecutiveCount++
      const words = c.text.trim().split(/\s+/).length
      const maxAllowed = words >= 2 || norm.length > 6 ? 1 : 2
      if (consecutiveCount <= maxAllowed) {
        pass1.push(c)
      }
    } else {
      prevNorm = norm
      consecutiveCount = 1
      pass1.push(c)
    }
  }

  // Pass 2: Remove 30-second window periodic hallucination loops
  // (e.g. "Door to door", "Stand up", "I'm happy", "Thank you" repeating every ~25-35 seconds
  // across an ambient scene even when separated by another minor sound or line).
  const pass2: SrtCue[] = []
  const recentHistory = new Map<string, number[]>()

  for (const c of pass1) {
    const norm = normalize(c.text)
    const history = recentHistory.get(norm) || []

    let isPeriodicLoop = false
    if (history.length > 0) {
      const lastSeen = history[history.length - 1]
      const deltaSec = (c.startMs - lastSeen) / 1000

      // If identical phrase repeats within typical Whisper 30s chunk window (10-45s)
      // and has already occurred 2+ times in the scene:
      if (deltaSec >= 10 && deltaSec <= 45 && history.length >= 2) {
        isPeriodicLoop = true
      } else if (deltaSec < 10 && history.length >= 1) {
        // Repeated within less than 10 seconds
        isPeriodicLoop = true
      }
    }

    if (!isPeriodicLoop) {
      pass2.push(c)
      history.push(c.startMs)
      // Only keep timestamps within a 5-minute sliding window
      const cutoff = c.startMs - 300000
      recentHistory.set(
        norm,
        history.filter((t) => t >= cutoff)
      )
    }
  }

  return pass2
    .filter((c) => {
      const t = c.text.trim()
      return t.length > 0 && t !== '-'
    })
    .map((c, i) => ({
      ...c,
      index: i + 1
    }))
}

/**
 * Generates an available unique file path by adding " (1)", " (2)", etc. before the extension
 * if a file already exists at targetPath.
 * Example: "movie.sinhala.translated.srt" -> "movie.sinhala.translated (1).srt"
 */
export function pathTaken(filePath: string): boolean {
  // lstat, not existsSync: a dangling symlink counts as taken, or writing would follow it
  return fs.lstatSync(filePath, { throwIfNoEntry: false }) !== undefined
}

export function getUniqueFilePath(targetPath: string): string {
  if (!pathTaken(targetPath)) {
    return targetPath
  }
  const ext = path.extname(targetPath)
  const dir = path.dirname(targetPath)
  const base = path.basename(targetPath, ext)

  let counter = 1
  let candidate = path.join(dir, `${base} (${counter})${ext}`)
  while (pathTaken(candidate)) {
    counter++
    candidate = path.join(dir, `${base} (${counter})${ext}`)
  }
  return candidate
}

export interface LeadingRecapInfo {
  cueCount: number
  startMs: number
  startTimeStr: string
  endMs: number
  endTimeStr: string
}

const RECAP_KEYWORDS = [
  'previously on',
  'last season on',
  'last week on',
  'පසුගිය කතා',
  'පසුගිය සමයෙන්',
  'පසුගිය සතියේ'
]

const CREDIT_KEYWORDS = [
  'www.',
  '.com',
  '.lk',
  '.org',
  'baiscopelk',
  'opensubtitles',
  'subscene',
  'zoom.lk',
  'cineru'
]

export function isRecapKeywordText(text: string): boolean {
  const lower = text.toLowerCase()
  return RECAP_KEYWORDS.some((kw) => lower.includes(kw))
}

export function isStyledRecapCue(text: string): boolean {
  const lower = text.toLowerCase()
  return lower.includes('<i>') || lower.includes('<font')
}

function isCreditCue(text: string): boolean {
  const lower = text.toLowerCase()
  return CREDIT_KEYWORDS.some((kw) => lower.includes(kw))
}

const BANNER_EXTRA_KEYWORDS = [
  'උපසිරැසි ගැන්වීම',
  'පරිවර්ථන අයිතිය',
  'උපසිරැස සඳහා',
  'subtitles by',
  'synced by',
  'translated by',
  'ripped by'
]

function isBannerText(text: string): boolean {
  const lower = text.toLowerCase()
  return isCreditCue(lower) || BANNER_EXTRA_KEYWORDS.some((kw) => lower.includes(kw))
}

/** Song lyrics (♪) and site/credit banners anywhere in the file: lines with no spoken counterpart to align to. */
export function isNonDialogueCue(text: string): boolean {
  const plain = text.replace(/<\/?[^>]+>/g, '').trim()
  return /^[♪♫]|[♪♫]$/.test(plain) || isBannerText(plain)
}

function isNonDialogueBannerCue(cue: SrtCue, index: number, totalCount: number): boolean {
  const lower = cue.text.toLowerCase()
  if (isBannerText(lower)) {
    return true
  }
  const isEdge = index < 5 || index >= totalCount - 5
  if (!isEdge) return false

  const plain = cue.text.replace(/<\/?[^>]+>/g, '').trim()
  if (
    /\[\s*season\s*\d+[^[\]]*episode\s*\d+\s*\]/i.test(plain) ||
    /^[^\n]{0,40}\bS\d{1,2}E\d{1,2}\b[^\n]{0,20}$/i.test(plain)
  ) {
    return true
  }

  const durMs = cue.endMs - cue.startMs
  if (durMs >= 15_000 && (lower.includes('<font') || lower.includes('<b>'))) {
    return true
  }

  return false
}

/**
 * Separates contiguous leading/trailing non-dialogue credit and title banners
 * so long banners (e.g. 30s-200s site credits) do not distort ffsubsync timing or duration checks.
 */
export function splitEdgeBanners(cues: SrtCue[]): {
  leadingBanners: SrtCue[]
  dialogueCues: SrtCue[]
  trailingBanners: SrtCue[]
} {
  if (!cues || cues.length < 20) {
    return { leadingBanners: [], dialogueCues: cues || [], trailingBanners: [] }
  }

  let start = 0
  while (start < Math.min(5, cues.length) && isNonDialogueBannerCue(cues[start], start, cues.length)) {
    start++
  }

  let end = cues.length
  while (
    end > Math.max(start, cues.length - 5) &&
    isNonDialogueBannerCue(cues[end - 1], end - 1, cues.length)
  ) {
    end--
  }

  if (end - start < 15) {
    return { leadingBanners: [], dialogueCues: cues, trailingBanners: [] }
  }

  return {
    leadingBanners: cues.slice(0, start),
    dialogueCues: cues.slice(start, end).map((c, idx) => ({ ...c, index: idx + 1 })),
    trailingBanners: cues.slice(end)
  }
}

/**
 * Re-attaches leading and trailing non-dialogue banners to aligned dialogue cues.
 */
export function reattachEdgeBanners(
  alignedDialogue: SrtCue[],
  origDialogue: SrtCue[],
  leadingBanners: SrtCue[],
  trailingBanners: SrtCue[]
): SrtCue[] {
  if (alignedDialogue.length === 0 || origDialogue.length === 0) {
    return alignedDialogue
  }

  const earliestAlignedStartMs = Math.min(...alignedDialogue.map((c) => c.startMs))
  const leadShiftMs = earliestAlignedStartMs - origDialogue[0].startMs

  const shiftedLeading: SrtCue[] = leadingBanners.map((b) => {
    const startMs = Math.max(0, Math.round(b.startMs + leadShiftMs))
    let endMs = Math.max(startMs + 500, Math.round(b.endMs + leadShiftMs))
    if (earliestAlignedStartMs - startMs >= 1000 && endMs > earliestAlignedStartMs - 50) {
      endMs = earliestAlignedStartMs - 50
    }
    return { ...b, startMs, endMs: Math.max(startMs + 500, endMs) }
  })

  const lastAligned = alignedDialogue[alignedDialogue.length - 1]
  const lastOrig = origDialogue[origDialogue.length - 1]
  const trailShiftMs = lastAligned.endMs - lastOrig.endMs

  const shiftedTrailing: SrtCue[] = []
  let prevTrailEnd = lastAligned.endMs + 200
  for (const b of trailingBanners) {
    const dur = Math.max(1000, b.endMs - b.startMs)
    const startMs = Math.max(prevTrailEnd, Math.round(b.startMs + trailShiftMs))
    const endMs = startMs + dur
    shiftedTrailing.push({ ...b, startMs, endMs })
    prevTrailEnd = endMs + 50
  }

  return [...shiftedLeading, ...alignedDialogue, ...shiftedTrailing].map((c, idx) => ({
    ...c,
    index: idx + 1
  }))
}

/**
 * Detects a leading TV "Previously on..." recap (and optional trailing site banner)
 * at the start of an SRT file so sync can skip it when the video lacks the recap.
 */
export function detectLeadingRecap(cues: SrtCue[]): LeadingRecapInfo | null {
  if (!cues || cues.length < 15) return null

  const firstFewText = cues
    .slice(0, 3)
    .map((c) => c.text.toLowerCase())
    .join(' ')
  const hasExplicitRecapKeyword = RECAP_KEYWORDS.some((kw) => firstFewText.includes(kw))
  const startsStyled = isStyledRecapCue(cues[0].text)

  if (!hasExplicitRecapKeyword && !startsStyled) return null

  const maxInspect = Math.min(cues.length - 10, 80)
  let endIdx = 0

  for (let i = 0; i < maxInspect; i++) {
    const c = cues[i]
    if (c.startMs > 300_000) break

    const styled = isStyledRecapCue(c.text)
    const credit = isCreditCue(c.text)

    if (styled || credit || (hasExplicitRecapKeyword && c.startMs <= 90_000)) {
      endIdx = i + 1
      // Stop right after a site credit banner that follows the recap
      if (credit && i >= 2) {
        break
      }
      // If there's a large gap (>= 8s) to the next cue and next cue isn't styled/credit, recap ended
      const next = cues[i + 1]
      if (next && next.startMs - c.endMs >= 8000 && !isStyledRecapCue(next.text) && !isCreditCue(next.text)) {
        break
      }
    } else {
      break
    }
  }

  // Require at least 3 cues and >= 20s duration (unless explicit recap keyword + >= 3 cues)
  if (endIdx < 3) return null
  const recapSlice = cues.slice(0, endIdx)
  const startMs = Math.min(...recapSlice.map((c) => c.startMs))
  const endMs = Math.max(...recapSlice.map((c) => c.endMs))
  const spanMs = endMs - startMs
  if (!hasExplicitRecapKeyword && spanMs < 20_000) return null
  if (cues.length - endIdx < 10) return null

  return {
    cueCount: endIdx,
    startMs,
    startTimeStr: formatHms(startMs),
    endMs,
    endTimeStr: formatHms(endMs)
  }
}

/**
 * Writes a temporary SRT copy with the first `skipCueCount` cues removed.
 */
export function createRecapTrimmedSrt(srcPath: string, outPath: string, skipCueCount: number): boolean {
  try {
    const content = readSubtitleFile(srcPath)
    const cues = parseSrt(content)
    if (!cues || cues.length <= skipCueCount) return false
    const trimmed = cues.slice(skipCueCount).map((c, idx) => ({
      ...c,
      index: idx + 1
    }))
    fs.writeFileSync(outPath, writeSrt(trimmed), 'utf-8')
    return true
  } catch {
    return false
  }
}
