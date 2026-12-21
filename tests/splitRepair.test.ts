import { describe, it, expect } from 'vitest'
import { repairSplitOutputWithTags, tagSrtCuesForSplit, hasSteadySegmentOffsets, SrtCue } from '../src/main/srtTools'
import { isSpeedScaled, nextPass2Window } from '../src/main/syncEngine'

// Builds Pass-1 cues (4s apart) and the tagged Pass-2 output with a per-cue offset
const cue = (i: number, startMs: number): SrtCue => ({ index: i + 1, startMs, endMs: startMs + 2000, text: `line ${i}` })
function scenario(groups: Array<{ count: number; startMs: number; offsetMs: number }>) {
  const p1: SrtCue[] = []
  const offsets: number[] = []
  for (const g of groups) {
    for (let k = 0; k < g.count; k++) {
      p1.push(cue(p1.length, g.startMs + k * 4000))
      offsets.push(g.offsetMs)
    }
  }
  const p2 = tagSrtCuesForSplit(p1)
    .map((c, i) => ({ ...c, startMs: c.startMs + offsets[i], endMs: c.endMs + offsets[i] }))
    .sort((a, b) => a.startMs - b.startMs)
  return { p1, out: repairSplitOutputWithTags(p1, p2).cues }
}
const shiftOf = (p1: SrtCue[], out: SrtCue[], i: number) => out.find((c) => c.text === p1[i].text)!.startMs - p1[i].startMs

describe('repairSplitOutputWithTags', () => {
  it('keeps a cold-open scene that needs its own earlier shift', () => {
    // 10-cue cold open needs -36s; the episode after the intro needs 0s
    const { p1, out } = scenario([
      { count: 10, startMs: 100_000, offsetMs: -36_000 },
      { count: 60, startMs: 200_000, offsetMs: 0 }
    ])
    expect(shiftOf(p1, out, 0)).toBe(-36_000)
    expect(shiftOf(p1, out, 9)).toBe(-36_000)
    expect(shiftOf(p1, out, 10)).toBe(0)
  })

  it('still repairs a small group that jumped into the middle of the episode', () => {
    // 8 cues inside the episode jumped -40s and would land on top of earlier dialogue
    const { p1, out } = scenario([
      { count: 40, startMs: 100_000, offsetMs: 0 },
      { count: 8, startMs: 260_000, offsetMs: -40_000 },
      { count: 40, startMs: 300_000, offsetMs: 0 }
    ])
    expect(shiftOf(p1, out, 40)).toBe(0)
    expect(shiftOf(p1, out, 47)).toBe(0)
  })

  it('does not treat a later small group as an opening scene', () => {
    // a real 8-cue scene before it means the -36s group is not the opening: old behaviour (repaired)
    const { p1, out } = scenario([
      { count: 8, startMs: 20_000, offsetMs: 0 },
      { count: 8, startMs: 100_000, offsetMs: -36_000 },
      { count: 60, startMs: 200_000, offsetMs: 0 }
    ])
    expect(shiftOf(p1, out, 8)).not.toBe(-36_000)
  })
})

describe('hasSteadySegmentOffsets', () => {
  const anchor = Array.from({ length: 40 }, (_, i) => cue(i, 60_000 + i * 4000))
  const tagged = tagSrtCuesForSplit(anchor)

  it('accepts constant-offset segments (a real cut)', () => {
    const out = tagged.map((c, i) => ({ ...c, startMs: c.startMs + (i < 20 ? -30_000 : 15_000) }))
    expect(hasSteadySegmentOffsets(anchor, out)).toBe(true)
  })

  it('rejects output whose speed was re-scaled', () => {
    const out = tagged.map((c) => ({ ...c, startMs: Math.round(c.startMs * 1.063) }))
    expect(hasSteadySegmentOffsets(anchor, out)).toBe(false)
  })
})

describe('isSpeedScaled', () => {
  const orig = Array.from({ length: 40 }, (_, i) => cue(i, 60_000 + i * 4000))

  it('detects a Pass 1 speed change even when a cue was dropped', () => {
    const scaled = orig.filter((_, i) => i !== 5).map((c) => ({ ...c, startMs: Math.round(c.startMs * 1.042) + 100_000 }))
    expect(isSpeedScaled(orig, scaled)).toBe(true)
  })

  it('ignores a pure offset shift', () => {
    const shifted = orig.slice(2).map((c) => ({ ...c, startMs: c.startMs - 61_000 }))
    expect(isSpeedScaled(orig, shifted)).toBe(false)
  })
})

describe('repairSplitOutputWithTags with lines left out of Pass 2', () => {
  it('keeps a scene whose lines are split by a long block of left-out lyrics', () => {
    // 17 lines, 8 lyric lines left out of Pass 2, 10 more lines of the same scene (-164s), then other scenes
    const plan = [
      ...Array(17).fill(-164_000),
      ...Array(8).fill(null),
      ...Array(10).fill(-164_000),
      ...Array(34).fill(-160_000)
    ]
    const p1 = plan.map((_, i) => cue(i, 300_000 + i * 4000))
    for (let k = 0; k < 60; k++) {
      p1.push(cue(p1.length, 900_000 + k * 4000))
      plan.push(0)
    }
    const p2 = tagSrtCuesForSplit(p1)
      .map((c, i) => (plan[i] === null ? null : { ...c, startMs: c.startMs + plan[i]!, endMs: c.endMs + plan[i]! }))
      .filter((c): c is SrtCue => c !== null)
    const out = repairSplitOutputWithTags(p1, p2).cues
    expect(shiftOf(p1, out, 30)).toBe(-164_000)
  })
})

describe('nextPass2Window', () => {
  const edge = (offsetSec: number) => [{ cues: 26, offsetSec }]
  it('widens 160 -> 240 -> 900 while a big scene keeps hitting the edge', () => {
    expect(nextPass2Window(160, 160, edge(-159.6))).toBe(240)
    expect(nextPass2Window(240, 160, edge(-238))).toBe(900)
    expect(nextPass2Window(900, 160, edge(-899))).toBeNull()
  })
  it('stops when no big scene is at the edge', () => {
    expect(nextPass2Window(160, 160, edge(-120))).toBeNull()
    expect(nextPass2Window(160, 160, [{ cues: 10, offsetSec: -159.6 }])).toBeNull()
  })
  it('goes straight to 900 when 1.5x would pass it', () => {
    expect(nextPass2Window(700, 700, edge(-699))).toBe(900)
  })
})
