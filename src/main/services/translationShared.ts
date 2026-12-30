import { SrtCue, hasInvalidSinhalaScript, sanitizeSinhalaScript } from '../srtTools'
import { AI_MODELS_CONFIG } from '@shared/aiModels'

/** Code shared by the Gemini and OpenAI translators. */

export function cleanTranslationText(text: string, targetLang?: string): string {
  if (!text) return ''
  if (targetLang === 'si') {
    return sanitizeSinhalaScript(text.trim())
  }
  return text.replace(/[ \t]{2,}/g, ' ').trim()
}

/**
 * Validates one translated cue for target-script purity. When a Sinhala cue contains
 * foreign-script characters or broken vowel signs, returns a sanitized `dirtyFallback`
 * so the caller can retry the cue first and only fall back to stripping if retries fail.
 */
export function partitionTranslatedCue(
  rawText: string,
  targetLang?: string
): { clean?: string; dirtyFallback?: string } {
  const trimmed = rawText?.trim() || ''
  if (!trimmed) return {}
  if (targetLang === 'si' && hasInvalidSinhalaScript(trimmed)) {
    const fallback = sanitizeSinhalaScript(trimmed)
    return fallback ? { dirtyFallback: fallback } : {}
  }
  const clean = cleanTranslationText(trimmed, targetLang)
  return clean ? { clean } : {}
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

/** What one request to a provider gave back: the translated lines it parsed, or the HTTP error. */
export type ProviderReply =
  | { ok: true; lines: Record<number, string>; dirtyLines?: Record<number, string> }
  | { ok: false; status: number; detail: string }

/** The model in use and its fallbacks; shared by all batches of a run, so a model switch sticks. */
export interface ModelChain {
  current: string
  candidates: string[]
}

// A bad key or bad request: no other model or later attempt can fix it, so fail at once
const FATAL_STATUSES = [400, 401, 403]
const CASCADE_STATUSES = [429, 500, 502, 503, 504]

/**
 * Translates one batch: each attempt tries the models in order until one answers, keeps the lines it
 * returned and re-sends only the missing ones. Lines still missing after the last attempt keep their
 * original text; the batch fails only when no line at all came back.
 */
export async function translateBatchWithRetries(
  batch: TranslationBatch,
  chain: ModelChain,
  send: (model: string, pending: SrtCue[]) => Promise<ProviderReply>,
  opts: {
    providerName: string
    onLog: (msg: string) => void
    isCancelled?: () => boolean
    onRateLimited: () => void
    onModelGone?: (model: string) => void
  }
): Promise<SrtCue[]> {
  const throwIfCancelled = () => {
    if (opts.isCancelled?.()) throw new Error('Subtitle generation cancelled by user.')
  }
  const fail = (detail: string) => new Error(`${opts.providerName} API: ${cleanApiError(detail)}`)
  const lineMap: Record<number, string> = {}
  const fallbackMap: Record<number, string> = {}
  const missing = () => batch.cues.filter((c) => !lineMap[c.index])
  const maxRetries = AI_MODELS_CONFIG.MAX_RETRIES
  let lastErrDetail = ''

  for (let attempt = 1; attempt <= maxRetries && missing().length > 0; attempt++) {
    throwIfCancelled()
    const pending = missing()
    let madeProgress = false

    for (const model of [chain.current, ...chain.candidates.filter((m) => m !== chain.current)]) {
      throwIfCancelled()
      let reply: ProviderReply
      try {
        reply = await send(model, pending)
      } catch (e: any) {
        throwIfCancelled()
        lastErrDetail = describeRequestError(e)
        continue
      }

      // 'in' narrows the union even without strictNullChecks; `reply.ok` does not
      if ('lines' in reply) {
        if (model !== chain.current) {
          chain.current = model
          opts.onLog(`[AI TRANSLATION] Switched to model: ${model}`)
        }
        let dirtyCount = 0
        for (const c of pending) {
          if (reply.lines[c.index]) {
            lineMap[c.index] = reply.lines[c.index]
            madeProgress = true
          } else if (reply.dirtyLines?.[c.index]) {
            fallbackMap[c.index] = reply.dirtyLines[c.index]
            dirtyCount++
          }
        }
        const remaining = missing().length
        if (remaining > 0) {
          lastErrDetail = dirtyCount > 0
            ? `Model returned mixed/invalid script characters (${dirtyCount} cue(s))`
            : `Model returned empty/incomplete cues (${remaining} missing)`
          if (attempt < maxRetries) {
            opts.onLog(
              dirtyCount > 0
                ? `[AI TRANSLATION] Batch ${batch.batchIdx}: ${remaining} line(s) missing or had invalid characters. Retrying only those lines...`
                : `[AI TRANSLATION] Batch ${batch.batchIdx}: ${remaining} line(s) missing. Retrying only those lines...`
            )
          }
        }
        break
      }

      lastErrDetail = reply.detail
      if (FATAL_STATUSES.includes(reply.status)) throw fail(reply.detail)
      if (reply.status === 404) {
        opts.onLog(`[AI TRANSLATION] Model '${model}' returned 404 (retired). Trying the next model...`)
        opts.onModelGone?.(model)
        chain.candidates = chain.candidates.filter((m) => m !== model)
        if (chain.current === model) chain.current = chain.candidates[0] || model
        continue
      }
      if (CASCADE_STATUSES.includes(reply.status)) {
        if (reply.status === 429) opts.onRateLimited()
        opts.onLog(`[AI TRANSLATION] Model '${model}' busy (${reply.status}). Trying the next model...`)
        continue
      }
      break
    }

    if (missing().length > 0 && attempt < maxRetries) {
      throwIfCancelled()
      const delayMs = madeProgress ? 800 : attempt * AI_MODELS_CONFIG.RETRY_BACKOFF_MS
      if (!madeProgress) {
        opts.onLog(`[AI TRANSLATION] Provider busy. Retrying in ${delayMs / 1000}s (attempt ${attempt + 1}/${maxRetries})...`)
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs))
    }
  }

  for (const c of batch.cues) {
    if (!lineMap[c.index] && fallbackMap[c.index]) {
      lineMap[c.index] = fallbackMap[c.index]
    }
  }

  const stillMissing = missing().length
  if (stillMissing === batch.cues.length) throw fail(lastErrDetail || 'No response')
  if (stillMissing > 0) {
    opts.onLog(`[AI TRANSLATION] Notice: ${stillMissing} cue(s) in batch ${batch.batchIdx} kept original text after ${maxRetries} attempts.`)
  }
  return batch.cues.map((c) => ({ ...c, text: lineMap[c.index] || c.text }))
}
