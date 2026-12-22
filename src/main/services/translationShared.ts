import { SrtCue, sanitizeSinhalaScript } from '../srtTools'
import { AI_MODELS_CONFIG } from '@shared/aiModels'

/** Code shared by the Gemini and OpenAI translators. */

export function cleanTranslationText(text: string, targetLang?: string): string {
  if (!text) return ''
  if (targetLang === 'si') {
    return sanitizeSinhalaScript(text.trim())
  }
  return text.replace(/[ \t]{2,}/g, ' ').trim()
}

export function buildRequestSignal(abortSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(AI_MODELS_CONFIG.REQUEST_TIMEOUT_MS)
  if (abortSignal && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([abortSignal, timeoutSignal])
  }
  return abortSignal || timeoutSignal
}

/** The provider's own message from a JSON error body, or the raw text. */
export function cleanApiError(detail: string): string {
  try {
    const parsed = JSON.parse(detail)
    if (parsed?.error?.message) return parsed.error.message
  } catch {
    // not JSON
  }
  return detail
}

export function describeRequestError(e: any): string {
  return e?.name === 'TimeoutError'
    ? `Request timed out after ${AI_MODELS_CONFIG.REQUEST_TIMEOUT_MS / 1000}s`
    : e?.message || 'Network error'
}

export interface TranslationBatch {
  batchIdx: number
  startIdx: number
  cues: SrtCue[]
}

export function splitIntoBatches(cues: SrtCue[], batchSize: number): TranslationBatch[] {
  const batches: TranslationBatch[] = []
  for (let i = 0; i < cues.length; i += batchSize) {
    batches.push({ batchIdx: batches.length + 1, startIdx: i, cues: cues.slice(i, i + batchSize) })
  }
  return batches
}

/**
 * Translates batches with up to CONCURRENCY workers. After a rate limit (isRateLimited) only worker 0 goes on.
 * Once any batch fails every worker stops, so no paid calls are made for a run that has already failed.
 */
export async function runTranslationBatches(
  batches: TranslationBatch[],
  translateBatch: (batch: TranslationBatch) => Promise<SrtCue[]>,
  options: {
    isCancelled?: () => boolean
    isRateLimited: () => boolean
    onBatchComplete?: (translated: SrtCue[]) => void
    onProgress?: (batchIdx: number, totalBatches: number) => void
  }
): Promise<SrtCue[]> {
  const total = batches.length
  const results: SrtCue[][] = new Array(total)
  let next = 0
  let completed = 0
  let failed = false

  const runWorker = async (workerIndex: number): Promise<void> => {
    if (workerIndex > 0 && AI_MODELS_CONFIG.WORKER_STAGGER_MS > 0) {
      await new Promise((resolve) => setTimeout(resolve, workerIndex * AI_MODELS_CONFIG.WORKER_STAGGER_MS))
    }
    while (!failed) {
      if (options.isCancelled?.()) {
        throw new Error('Subtitle generation cancelled by user.')
      }
      if (options.isRateLimited() && workerIndex > 0) return
      const idx = next++
      if (idx >= total) return
      try {
        results[idx] = await translateBatch(batches[idx])
      } catch (err) {
        failed = true
        throw err
      }
      options.onBatchComplete?.(results[idx])
      completed++
      options.onProgress?.(completed, total)
    }
  }

  const workerCount = Math.min(AI_MODELS_CONFIG.CONCURRENCY, Math.max(1, total))
  await Promise.all(Array.from({ length: workerCount }, (_, idx) => runWorker(idx)))
  return results.flat()
}
