import { SrtCue, sanitizeSinhalaScript } from '../srtTools'
import { AI_MODELS_CONFIG, buildDynamicOpenAiChain } from '@shared/aiModels'
import { DEFAULT_AI_PROMPT } from '@shared/translationPrompts'
import { EXTERNAL_LINKS } from '@shared/links'

const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions'
const OPENAI_BATCH_SIZE = 30

/**
 * Lists the model ids the key can use. Shared by key verification (Settings) and translation.
 */
export async function fetchOpenAiModelIds(
  apiKey: string
): Promise<{ ok: boolean; ids: string[]; error?: string }> {
  const res = await fetch(EXTERNAL_LINKS.OPENAI_MODELS_API, {
    headers: { Authorization: `Bearer ${apiKey}` }
  })
  if (!res.ok) {
    const errJson = await res.json().catch(() => null)
    return { ok: false, ids: [], error: errJson?.error?.message || `HTTP ${res.status}` }
  }
  const data = await res.json()
  const rawList = Array.isArray(data?.data) ? data.data : []
  return { ok: true, ids: rawList.map((m: any) => m.id || '') }
}

export async function getOpenAiCandidateModels(apiKey: string, preferredModel?: string): Promise<string[]> {
  try {
    const res = await fetchOpenAiModelIds(apiKey)
    if (res.ok) {
      return buildDynamicOpenAiChain(res.ids, preferredModel)
    }
  } catch {
    // fallback
  }
  return buildDynamicOpenAiChain([], preferredModel)
}

function cleanTranslationText(text: string, targetLang?: string): string {
  if (!text) return ''
  if (targetLang === 'si') {
    return sanitizeSinhalaScript(text.trim())
  }
  return text.replace(/[ \t]{2,}/g, ' ').trim()
}

function buildRequestSignal(abortSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(AI_MODELS_CONFIG.REQUEST_TIMEOUT_MS)
  if (abortSignal && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([abortSignal, timeoutSignal])
  }
  return abortSignal || timeoutSignal
}

export async function translateCuesWithOpenAI(
  cues: SrtCue[],
  apiKey: string,
  modelChoice: string | undefined,
  customPrompt: string | undefined,
  onLog: (msg: string) => void,
  onProgress?: (batchIdx: number, totalBatches: number) => void,
  options?: {
    isCancelled?: () => boolean
    abortSignal?: AbortSignal
    targetLang?: string
    onBatchComplete?: (translated: SrtCue[]) => void
  }
): Promise<SrtCue[]> {
  const candidateModels = await getOpenAiCandidateModels(apiKey, modelChoice)
  let currentModel = (modelChoice && modelChoice !== 'auto')
    ? modelChoice
    : (candidateModels[0] || 'gpt-4o-mini')

  onLog(`[AI TRANSLATION] Initiating OpenAI (${currentModel}) translation...`)
  const instruction = customPrompt && customPrompt.trim().length > 0 ? customPrompt.trim() : DEFAULT_AI_PROMPT
  const batches: Array<{ batchIdx: number; startIdx: number; cues: SrtCue[] }> = []
  for (let i = 0; i < cues.length; i += OPENAI_BATCH_SIZE) {
    batches.push({ batchIdx: batches.length + 1, startIdx: i, cues: cues.slice(i, i + OPENAI_BATCH_SIZE) })
  }
  const totalBatches = batches.length
  const throwIfCancelled = () => {
    if (options?.isCancelled?.()) {
      throw new Error('Subtitle generation cancelled by user.')
    }
  }
  let rateLimitDetected = false

  const translateSingleBatch = async (entry: { batchIdx: number; startIdx: number; cues: SrtCue[] }): Promise<SrtCue[]> => {
    const { batchIdx, startIdx, cues: batch } = entry
    throwIfCancelled()
    onLog(`[AI TRANSLATION] Translating batch ${batchIdx} of ${totalBatches}...`)

    // The lines just before the batch help the model keep tone, names and pronouns consistent
    const contextCues = cues.slice(Math.max(0, startIdx - AI_MODELS_CONFIG.CONTEXT_WINDOW_CUES), startIdx)
    const contextBlock = contextCues.length > 0
      ? `Previous lines, for context only (do NOT translate or output these):\n${contextCues
          .map((c) => `- ${c.text.replace(/\n/g, ' ')}`)
          .join('\n')}\n\nTranslate these lines:\n`
      : ''

    const lineMap: Record<number, string> = {}
    let lastErrDetail = ''
    const maxRetries = AI_MODELS_CONFIG.MAX_RETRIES
    const missingCues = () => batch.filter((c) => !lineMap[c.index])

    for (let attempt = 1; attempt <= maxRetries && missingCues().length > 0; attempt++) {
      throwIfCancelled()
      const pending = missingCues()
      const promptText = pending.map((c) => `[${c.index}] ${c.text.replace(/\n/g, ' ')}`).join('\n')
      let madeProgress = false

      const activeCandidates = [currentModel, ...candidateModels.filter((m) => m !== currentModel)]
      for (const model of activeCandidates) {
        throwIfCancelled()
        try {
          const response = await fetch(OPENAI_CHAT_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`
            },
            signal: buildRequestSignal(options?.abortSignal),
            body: JSON.stringify({
              model,
              messages: [
                { role: 'system', content: instruction },
                { role: 'user', content: `${contextBlock}${promptText}` }
              ],
              temperature: 0.3
            })
          })

          if (response.ok) {
            if (model !== currentModel) {
              currentModel = model
              onLog(`[AI TRANSLATION] Switched to active OpenAI model: ${model}`)
            }
            const data = await response.json()
            const content: string = data?.choices?.[0]?.message?.content || ''
            for (const l of content.split('\n')) {
              const m = l.trim().match(/^\[(\d+)\]\s*(.*)$/)
              if (!m) continue
              const idx = parseInt(m[1], 10)
              const text = cleanTranslationText(m[2], options?.targetLang)
              // Keep only lines we asked for; partial answers are kept and only the missing lines are re-sent
              if (text && pending.some((c) => c.index === idx)) {
                lineMap[idx] = text
                madeProgress = true
              }
            }
            const remaining = missingCues().length
            if (remaining > 0) {
              lastErrDetail = `Model returned incomplete cues (${remaining} missing)`
              if (attempt < maxRetries) {
                onLog(`[AI TRANSLATION] Model missed ${remaining} line(s) in batch ${batchIdx}. Retrying only those lines...`)
              }
            }
            break
          }

          const status = response.status
          lastErrDetail = await response.text()
          if ([429, 500, 502, 503, 504].includes(status)) {
            if (status === 429) rateLimitDetected = true
            onLog(`[AI TRANSLATION] OpenAI model '${model}' busy (${status}). Trying alternative...`)
            continue
          }
          break
        } catch (e: any) {
          throwIfCancelled()
          lastErrDetail = e?.name === 'TimeoutError'
            ? `Request timed out after ${AI_MODELS_CONFIG.REQUEST_TIMEOUT_MS / 1000}s`
            : (e?.message || 'Network error')
        }
      }

      if (missingCues().length > 0 && attempt < maxRetries) {
        const delayMs = madeProgress ? 800 : attempt * AI_MODELS_CONFIG.RETRY_BACKOFF_MS
        await new Promise((resolve) => setTimeout(resolve, delayMs))
      }
    }

    const stillMissing = missingCues().length
    if (stillMissing === batch.length) {
      let cleanErr = lastErrDetail
      try {
        const parsed = JSON.parse(lastErrDetail)
        if (parsed?.error?.message) {
          cleanErr = parsed.error.message
        }
      } catch {
        // ignore
      }
      throw new Error(`OpenAI API: ${cleanErr}`)
    }
    if (stillMissing > 0) {
      onLog(`[AI TRANSLATION] Notice: ${stillMissing} cue(s) in batch ${batchIdx} kept original text after ${maxRetries} attempts.`)
    }

    return batch.map((c) => ({ ...c, text: lineMap[c.index] || c.text }))
  }

  const batchResults: SrtCue[][] = new Array(totalBatches)
  let nextBatchPointer = 0
  let completedBatches = 0
  const workerCount = Math.min(AI_MODELS_CONFIG.CONCURRENCY, Math.max(1, totalBatches))
  const runWorker = async (workerIndex: number): Promise<void> => {
    if (workerIndex > 0 && AI_MODELS_CONFIG.WORKER_STAGGER_MS > 0) {
      await new Promise((resolve) => setTimeout(resolve, workerIndex * AI_MODELS_CONFIG.WORKER_STAGGER_MS))
    }
    while (true) {
      throwIfCancelled()
      // After a rate limit (429), continue with a single worker
      if (rateLimitDetected && workerIndex > 0) return
      const idx = nextBatchPointer++
      if (idx >= totalBatches) return
      batchResults[idx] = await translateSingleBatch(batches[idx])
      options?.onBatchComplete?.(batchResults[idx])
      completedBatches++
      onProgress?.(completedBatches, totalBatches)
    }
  }

  await Promise.all(Array.from({ length: workerCount }, (_, idx) => runWorker(idx)))
  return batchResults.flat()
}
