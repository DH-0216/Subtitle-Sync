import { describe, it, expect, vi, afterAll } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import { join } from 'path'
import type { SrtCue } from '../src/main/srtTools'

const userData = fs.mkdtempSync(join(os.tmpdir(), 'subsync-test-'))
vi.mock('electron', () => ({ app: { getPath: () => userData } }))

// Fake provider: the test sets what each call returns and records what was sent
const calls: SrtCue[][] = []
let fakeTranslate: (cues: SrtCue[], onBatch?: (b: SrtCue[]) => void) => Promise<SrtCue[]>
vi.mock('../src/main/services/geminiTranslator', () => ({
  translateCuesWithGemini: (cues: SrtCue[], _k: string, _m: string, _p: string, _l: unknown, _pr: unknown, opts: any) => {
    calls.push(cues)
    return fakeTranslate(cues, opts?.onBatchComplete)
  }
}))

const { translateCuesViaAi } = await import('../src/main/generatorEngine')

afterAll(() => fs.rmSync(userData, { recursive: true, force: true }))

const cues: SrtCue[] = [1, 2, 3, 4].map((i) => ({ index: i, startMs: i * 1000, endMs: i * 1000 + 800, text: `line ${i}` }))
const run = () => translateCuesViaAi(cues, 'gemini', 'key', 'model', undefined, () => {}, undefined, 'si')

describe('translateCuesViaAi resume', () => {
  it('resends only unfinished lines after a failed run, including lines the model left unchanged', async () => {
    // Run 1: the first batch comes back (line 2 untranslated), then the provider fails
    fakeTranslate = async (batch, onBatch) => {
      onBatch?.([{ ...batch[0], text: 'T1' }, { ...batch[1], text: 'line 2' }])
      throw new Error('provider down')
    }
    await expect(run()).rejects.toThrow('provider down')

    // Run 2: only lines 2-4 are sent again, and line 1 comes from the cache
    fakeTranslate = async (batch) => batch.map((c) => ({ ...c, text: `T${c.index}` }))
    const out = await run()
    expect(calls[1].map((c) => c.index)).toEqual([2, 3, 4])
    expect(out.map((c) => c.text)).toEqual(['T1', 'T2', 'T3', 'T4'])

    // A finished run removes its cache: run 3 sends everything again
    await run()
    expect(calls[2].map((c) => c.index)).toEqual([1, 2, 3, 4])
  })
})
