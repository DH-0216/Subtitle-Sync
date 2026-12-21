import { describe, it, expect } from 'vitest'
import { repairSplitOutputWithTags, tagSrtCuesForSplit, SrtCue } from '../src/main/srtTools'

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
