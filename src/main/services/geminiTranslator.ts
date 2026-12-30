import { app } from 'electron'
import * as fs from 'fs'
import { join } from 'path'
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
import { getGeminiGenerateUrl, getGeminiVerifyUrl } from '@shared/links'
import {
  AI_MODELS_CONFIG,
  GeminiThinkingLevel,
  buildDynamicGeminiChain,
  isValidGeminiThinkingLevel
} from '@shared/aiModels'
import { DEFAULT_AI_PROMPT } from '@shared/translationPrompts'

let geminiModelCache: {
  models: string[]
  timestamp: number
  keyHash: string
} | null = null

function getPersistedCachePath(): string | null {
  try {
    return typeof app?.getPath === 'function'
      ? join(app.getPath('userData'), 'gemini-models-cache.json')
      : null
  } catch {
    return null
  }
}

function readPersistedGeminiModels(): string[] {
  const cachePath = getPersistedCachePath()
  if (!cachePath) return []
  try {
    if (!fs.existsSync(cachePath)) return []
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf-8'))
    return Array.isArray(parsed?.models)
      ? parsed.models.filter((m: unknown): m is string => typeof m === 'string' && m.length > 0)
      : []
  } catch {
    return []
  }
}

function writePersistedGeminiModels(models: string[]): void {
  const cachePath = getPersistedCachePath()
  if (!cachePath) return
  try {
    fs.writeFileSync(cachePath, JSON.stringify({ models, updatedAt: Date.now() }, null, 2), 'utf-8')
  } catch {
    // Non-fatal: in-memory cache still works
  }
}

function applyPreferredModel(chain: string[], preferredModel?: string): string[] {
  if (preferredModel && preferredModel !== 'auto' && chain[0] !== preferredModel) {
    return [preferredModel, ...chain.filter((m) => m !== preferredModel)]
  }
  return chain
}

/**
 * Updates both the in-memory and on-disk dynamic Gemini fallback chain
 * so offline/fallback runs always use the latest live-discovered models.
 */
export function updateGeminiModelCache(apiKey: string, models: string[]): void {
  if (!models || models.length === 0) return
  geminiModelCache = {
    models: [...models],
    timestamp: Date.now(),
    keyHash: apiKey.slice(-6)
  }
  writePersistedGeminiModels(models)
}

/**
 * Immediately removes a retired/404 model from both in-memory and persisted fallback chains
 * and invalidates the cache TTL so the next lookup refreshes from the live API.
 */
export function evictGeminiModel(modelId: string): void {
  if (geminiModelCache) {
    geminiModelCache = {
      ...geminiModelCache,
      models: geminiModelCache.models.filter((m) => m !== modelId),
      timestamp: 0
    }
  }
  const persisted = readPersistedGeminiModels()
  if (persisted.length > 0) {
    const remaining = persisted.filter((m) => m !== modelId)
    writePersistedGeminiModels(remaining)
  }
}

/**
 * Lists the models the key can use for generateContent. Shared by key verification (Settings) and translation.
 */
export async function fetchGeminiModelList(
  apiKey: string
): Promise<{ ok: boolean; models: any[]; error?: string }> {
  const res = await fetch(getGeminiVerifyUrl(), {
    headers: { 'x-goog-api-key': apiKey }
  })
  if (!res.ok) {
    const errJson = await res.json().catch(() => null)
    return { ok: false, models: [], error: errJson?.error?.message || `HTTP ${res.status}` }
  }
  const data = await res.json()
  const rawList = Array.isArray(data?.models) ? data.models : []
  return {
    ok: true,
    models: rawList.filter((m: any) => {
      const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : []
      return methods.includes('generateContent')
    })
  }
}

export async function getActiveFallbackChain(
  apiKey: string,
  preferredModel?: string,
  onLog?: (msg: string) => void
): Promise<string[]> {
  const keyHash = apiKey.slice(-6)
  const now = Date.now()

  if (
    geminiModelCache &&
    geminiModelCache.keyHash === keyHash &&
    now - geminiModelCache.timestamp < AI_MODELS_CONFIG.CACHE_TTL_MS &&
    geminiModelCache.models.length > 0
  ) {
    return applyPreferredModel(geminiModelCache.models, preferredModel)
  }

  try {
    const res = await fetchGeminiModelList(apiKey)
    if (res.ok) {
      const rawIds = res.models.map((m: any) => m.name || '')

      const baseChain = buildDynamicGeminiChain(rawIds)
      if (baseChain.length > 0) {
        updateGeminiModelCache(apiKey, baseChain)
        return applyPreferredModel(baseChain, preferredModel)
      }
    }
  } catch (err: any) {
    onLog?.(`[AI TRANSLATION] Notice: Live model query failed (${err?.message || 'Network error'}). Using persisted fallback chain.`)
  }

  const persisted = readPersistedGeminiModels()
  return buildDynamicGeminiChain(persisted, preferredModel)
}

export async function resolveGeminiModel(apiKey: string, onLog: (msg: string) => void): Promise<string> {
  const candidates = await getActiveFallbackChain(apiKey, undefined, onLog)
  if (candidates.length > 0 && candidates[0] !== 'auto') {
    onLog(`[AI TRANSLATION] Selected primary active model: ${candidates[0]}`)
    return candidates[0]
  }
  return candidates[0] || AI_MODELS_CONFIG.GEMINI_EMERGENCY_SEEDS[0]
}

function parseGeminiResponseItems(
  content: string,
  targetLang?: string
): { lines: Record<number, string>; dirtyLines: Record<number, string> } {
  const lines: Record<number, string> = {}
  const dirtyLines: Record<number, string> = {}
  let parsedItems: Array<{ index: number; text: string }> = []

  const record = (idx: number, rawText: string) => {
    const { clean, dirtyFallback } = partitionTranslatedCue(rawText, targetLang)
    if (clean) {
      lines[idx] = clean
    } else if (dirtyFallback) {
      dirtyLines[idx] = dirtyFallback
    }
  }

  try {
    parsedItems = JSON.parse(content)
  } catch {
    const match = content.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
    if (match) {
      try {
        parsedItems = JSON.parse(match[1])
      } catch {
        // ignore
      }
    }
  }

  if (Array.isArray(parsedItems) && parsedItems.length > 0) {
    for (const item of parsedItems) {
      if (typeof item.index === 'number' && typeof item.text === 'string') {
        record(item.index, item.text)
      }
    }
  } else {
    const rawLines = content.split('\n').filter((l: string) => l.trim().length > 0)
    for (const l of rawLines) {
      const m = l.match(/^\[?(\d+)\]?[:\s-]+(.*)$/)
      if (m) {
        record(parseInt(m[1], 10), m[2])
      }
    }
  }

  return { lines, dirtyLines }
}

export async function translateCuesWithGemini(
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
    thinkingLevel?: GeminiThinkingLevel
    onBatchComplete?: (translated: SrtCue[]) => void
  }
): Promise<SrtCue[]> {
  const target = options?.targetLang || 'si'
  const thinkingLevel: GeminiThinkingLevel = isValidGeminiThinkingLevel(options?.thinkingLevel)
    ? options.thinkingLevel
    : AI_MODELS_CONFIG.THINKING_LEVEL
  onLog(`[AI TRANSLATION] Initiating Gemini ${target.toUpperCase()} translation (Thinking: ${thinkingLevel})...`)
  const currentModel = (modelChoice && modelChoice !== 'auto')
    ? modelChoice
    : await resolveGeminiModel(apiKey, onLog)

  onLog(`[AI TRANSLATION] Primary model: ${currentModel}`)
  const chain: ModelChain = { current: currentModel, candidates: await getActiveFallbackChain(apiKey, currentModel, onLog) }

  const instruction = customPrompt && customPrompt.trim().length > 0 ? customPrompt.trim() : DEFAULT_AI_PROMPT
  const batches = splitIntoBatches(cues, AI_MODELS_CONFIG.DEFAULT_BATCH_SIZE)
  const totalBatches = batches.length
  let rateLimitDetected = false

  const sendBatch = async (model: string, pending: SrtCue[], contextBlock: string): Promise<ProviderReply> => {
    const batchInputJson = JSON.stringify(pending.map((c) => ({ index: c.index, text: c.text.replace(/\n/g, ' ') })))
    const post = (useThinking: boolean) => {
      const genConfig: any = {
        temperature: AI_MODELS_CONFIG.TEMPERATURE,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              index: { type: 'INTEGER' },
              text: { type: 'STRING' }
            },
            required: ['index', 'text']
          }
        }
      }
      if (useThinking) {
        genConfig.thinkingConfig = { thinkingLevel }
      }
      return fetch(getGeminiGenerateUrl(model), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: instruction }] },
          contents: [
            {
              parts: [
                {
                  text: `${contextBlock}Input Subtitle Cues to Translate (JSON Array — return ONLY these exact indices):\n${batchInputJson}`
                }
              ]
            }
          ],
          generationConfig: genConfig
        }),
        signal: buildRequestSignal(options?.abortSignal)
      })
    }

    let response = await post(true)
    let detail = response.ok ? '' : await response.text()
    if (response.status === 400 && detail.toLowerCase().includes('thinkingconfig')) {
      // Models without thinking support reject thinkingConfig: send the same request without it
      response = await post(false)
      detail = response.ok ? '' : await response.text()
    }
    if (!response.ok) return { ok: false, status: response.status, detail }
    const data = await response.json()
    const content = data?.candidates?.[0]?.content?.parts?.[0]?.text || ''
    const parsed = parseGeminiResponseItems(content, options?.targetLang)
    return { ok: true, lines: parsed.lines, dirtyLines: parsed.dirtyLines }
  }

  const translateSingleBatch = (batchEntry: TranslationBatch): Promise<SrtCue[]> => {
    if (options?.isCancelled?.()) {
      throw new Error('Subtitle generation cancelled by user.')
    }
    onLog(`[AI TRANSLATION] Translating batch ${batchEntry.batchIdx} of ${totalBatches}...`)

    const contextStart = Math.max(0, batchEntry.startIdx - AI_MODELS_CONFIG.CONTEXT_WINDOW_CUES)
    const contextCues = cues.slice(contextStart, batchEntry.startIdx)
    const contextBlock = contextCues.length > 0
      ? `Preceding Dialogue Context (READ-ONLY for tone, pronouns, and continuity — DO NOT translate or include in JSON output):\n${JSON.stringify(
          contextCues.map((c) => ({ index: c.index, text: c.text.replace(/\n/g, ' ') }))
        )}\n\n`
      : ''

    return translateBatchWithRetries(batchEntry, chain, (model, pending) => sendBatch(model, pending, contextBlock), {
      providerName: 'Gemini',
      onLog,
      isCancelled: options?.isCancelled,
      onRateLimited: () => {
        rateLimitDetected = true
      },
      onModelGone: evictGeminiModel
    })
  }

  return runTranslationBatches(batches, translateSingleBatch, {
    isCancelled: options?.isCancelled,
    isRateLimited: () => rateLimitDetected,
    onBatchComplete: options?.onBatchComplete,
    onProgress
  })
}
