import { describe, it, expect, vi } from 'vitest'
import { splitIntoBatches, translateBatchWithRetries, ProviderReply } from '../src/main/services/translationShared'
import type { SrtCue } from '../src/main/srtTools'

const cues: SrtCue[] = [1, 2, 3].map((i) => ({ index: i, startMs: i * 1000, endMs: i * 1000 + 800, text: `line ${i}` }))
const opts = { providerName: 'Test', onLog: () => {}, onRateLimited: () => {} }

describe('translateBatchWithRetries', () => {
  it('fails at once on a bad key instead of trying every model and attempt', async () => {
    let calls = 0
    const send = async (): Promise<ProviderReply> => {
      calls++
      return { ok: false, status: 401, detail: '{"error":{"message":"Invalid API key"}}' }
    }
    const chain = { current: 'a', candidates: ['a', 'b', 'c'] }
    await expect(translateBatchWithRetries(splitIntoBatches(cues, 3)[0], chain, send, opts)).rejects.toThrow(
      'Test API: Invalid API key'
    )
    expect(calls).toBe(1)
  })

  it('keeps the lines already translated when later requests fail', async () => {
    let calls = 0
    const send = async (): Promise<ProviderReply> => {
      calls++
      // First answer misses line 3; the retry for it hits a server error
      return calls === 1 ? { ok: true, lines: { 1: 'T1', 2: 'T2' } } : { ok: false, status: 500, detail: 'down' }
    }
    const chain = { current: 'a', candidates: ['a'] }
    vi.useFakeTimers()
    const run = translateBatchWithRetries(splitIntoBatches(cues, 3)[0], chain, send, opts)
    await vi.runAllTimersAsync()
    const out = await run
    vi.useRealTimers()
    expect(out.map((c) => c.text)).toEqual(['T1', 'T2', 'line 3'])
  })
})
