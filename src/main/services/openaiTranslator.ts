import { SrtCue } from '../srtTools'
import {
  partitionTranslatedCue,
  buildRequestSignal,
  splitIntoBatches,
  runTranslationBatches,
  translateBatchWithRetries,
  ModelChain,
  ProviderReply,
  TranslationBatch
} from './translationShared'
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
  const chain: ModelChain = {
    current: (modelChoice && modelChoice !== 'auto') ? modelChoice : (candidateModels[0] || 'gpt-4o-mini'),
    candidates: candidateModels
  }

  onLog(`[AI TRANSLATION] Initiating OpenAI (${chain.current}) translation...`)
  const instruction = customPrompt && customPrompt.trim().length > 0 ? customPrompt.trim() : DEFAULT_AI_PROMPT
  const batches = splitIntoBatches(cues, OPENAI_BATCH_SIZE)
  const totalBatches = batches.length
  let rateLimitDetected = false

  const sendBatch = async (model: string, pending: SrtCue[], contextBlock: string): Promise<ProviderReply> => {
    const promptText = pending.map((c) => `[${c.index}] ${c.text.replace(/\n/g, ' ')}`).join('\n')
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
        temperature: AI_MODELS_CONFIG.TEMPERATURE
      })
    })
    if (!response.ok) return { ok: false, status: response.status, detail: await response.text() }

    const data = await response.json()
    const content: string = data?.choices?.[0]?.message?.content || ''
    const lines: Record<number, string> = {}
    const dirtyLines: Record<number, string> = {}
    for (const l of content.split('\n')) {
      const m = l.trim().match(/^\[(\d+)\]\s*(.*)$/)
      if (!m) continue
      const idx = parseInt(m[1], 10)
      const { clean, dirtyFallback } = partitionTranslatedCue(m[2], options?.targetLang)
      if (clean) {
        lines[idx] = clean
      } else if (dirtyFallback) {
        dirtyLines[idx] = dirtyFallback
      }
    }
    return { ok: true, lines, dirtyLines }
  }

  const translateSingleBatch = (entry: TranslationBatch): Promise<SrtCue[]> => {
    if (options?.isCancelled?.()) {
      throw new Error('Subtitle generation cancelled by user.')
    }
    onLog(`[AI TRANSLATION] Translating batch ${entry.batchIdx} of ${totalBatches}...`)

    // The lines just before the batch help the model keep tone, names and pronouns consistent
    const contextCues = cues.slice(Math.max(0, entry.startIdx - AI_MODELS_CONFIG.CONTEXT_WINDOW_CUES), entry.startIdx)
    const contextBlock = contextCues.length > 0
      ? `Previous lines, for context only (do NOT translate or output these):\n${contextCues
          .map((c) => `- ${c.text.replace(/\n/g, ' ')}`)
          .join('\n')}\n\nTranslate these lines:\n`
      : ''

    return translateBatchWithRetries(entry, chain, (model, pending) => sendBatch(model, pending, contextBlock), {
      providerName: 'OpenAI',
      onLog,
      isCancelled: options?.isCancelled,
      onRateLimited: () => {
        rateLimitDetected = true
      }
    })
  }

  return runTranslationBatches(batches, translateSingleBatch, {
    isCancelled: options?.isCancelled,
    isRateLimited: () => rateLimitDetected,
    onBatchComplete: options?.onBatchComplete,
    onProgress
  })
}
