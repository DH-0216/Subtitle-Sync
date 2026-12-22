import { describe, it, expect } from 'vitest'
import { runTranslationBatches, splitIntoBatches } from '../src/main/services/translationShared'
import type { SrtCue } from '../src/main/srtTools'

const cues: SrtCue[] = Array.from({ length: 10 }, (_, i) => ({ index: i + 1, startMs: i * 1000, endMs: i * 1000 + 800, text: `line ${i + 1}` }))

describe('runTranslationBatches', () => {
  it('stops sending paid requests once a batch fails', async () => {
    const batches = splitIntoBatches(cues, 1)
    let calls = 0
    const run = runTranslationBatches(
      batches,
      async (batch) => {
        calls++
        if (batch.batchIdx === 2) throw new Error('provider down')
        return batch.cues
      },
      { isRateLimited: () => false }
    )
    await expect(run).rejects.toThrow('provider down')
    // One worker per CONCURRENCY slot may already be mid-request; nothing new starts after the failure
    expect(calls).toBeLessThanOrEqual(3)
  })
})
