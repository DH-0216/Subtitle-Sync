import { describe, it, expect } from 'vitest'
import { cleanSdhFromCues, hasInvalidSinhalaScript, sanitizeSinhalaScript, SrtCue } from '../src/main/srtTools'
import {
  DEFAULT_AI_PROMPT,
  PREVIOUS_DEFAULT_SINHALA_PROMPT,
  isLegacyDefaultSinhalaPrompt,
  needsAiTranslation,
  resolveEffectiveAiPrompt
} from '../src/shared/translationPrompts'

const cue = (text: string, i = 1): SrtCue => ({ index: i, startMs: i * 1000, endMs: i * 1000 + 800, text })
const clean = (...texts: string[]) => cleanSdhFromCues(texts.map((t, i) => cue(t, i + 1))).map((c) => c.text)

describe('cleanSdhFromCues', () => {
  it('keeps dialogue in every script (Tamil, Hindi, Sinhala, Spanish)', () => {
    expect(clean('வணக்கம், எப்படி இருக்கிறீர்கள்?', 'नमस्ते, आप कैसे हैं?', 'ආයුබෝවන්', '¿Qué pasa?')).toHaveLength(4)
  })

  it('removes sound effects and speaker labels', () => {
    expect(clean('[door slams]', '(sighs)', '♪ ♪', '(JOHN) Get down!')).toEqual(['Get down!'])
  })

  it('strips # lyric markers', () => {
    expect(clean('# Never gonna give you up #')).toEqual(['Never gonna give you up'])
  })

  it('keeps ordinary words in brackets and the # sign before a number', () => {
    expect(clean('I said (come here now)', "I'm your #1 fan")).toEqual(['I said (come here now)', "I'm your #1 fan"])
  })
})

describe('needsAiTranslation', () => {
  it('is true for every non-English translation language only', () => {
    expect(['si', 'ta', 'hi', 'es'].every(needsAiTranslation)).toBe(true)
    expect(needsAiTranslation('en')).toBe(false)
    expect(needsAiTranslation('original')).toBe(false)
  })
})

describe('Sinhala script validation & sanitization', () => {
  it('accepts valid spoken Sinhala including conjuncts, ZWJ rakaransaya, and punctuation', () => {
    expect(hasInvalidSinhalaScript('ඉතින්, අපි කවද්ද නැව් නගින්නේ?')).toBe(false)
    expect(hasInvalidSinhalaScript('ක්‍රමයක් නෑ — Ragnar කිව්වේ එහෙමයි.')).toBe(false)
    expect(hasInvalidSinhalaScript('කොහෙද යන්නේ?')).toBe(false)
  })

  it('flags and strips foreign Unicode scripts (Georgian, Hebrew, Cyrillic, Greek, Ethiopic, Thaana, Khmer)', () => {
    const samples = [
      'මම අשלමත් වුණා.',
      'මට ඔයාව දාලා යන්න გარდა වෙන ක්‍රමයක් නෑ',
      'හෙראלඩ්සන් නායකතුමා වгේ',
      'ඔබ όλοι දන්නා පරිදි',
      'ልއްචි, මට කෑම දෙන්න.',
      'ខែល! පලිහ ගන්න!'
    ]
    for (const s of samples) {
      expect(hasInvalidSinhalaScript(s)).toBe(true)
      expect(hasInvalidSinhalaScript(sanitizeSinhalaScript(s))).toBe(false)
    }
  })

  it('flags and repairs orphaned leading vowel signs and stacked vowel signs', () => {
    expect(hasInvalidSinhalaScript('ාතයි, හැමෝටම.')).toBe(true)
    expect(sanitizeSinhalaScript('ාතයි, හැමෝටම.')).toBe('තයි, හැමෝටම.')
    expect(hasInvalidSinhalaScript('ගැහැණුු අය')).toBe(true)
    expect(sanitizeSinhalaScript('ගැහැණුු අය')).toBe('ගැහැණු අය')
    expect(hasInvalidSinhalaScript('ඇතිෙන්න')).toBe(true)
  })
})

describe('resolveEffectiveAiPrompt legacy upgrade', () => {
  it('upgrades unmodified previous default Sinhala prompt while keeping custom prompts intact', () => {
    expect(isLegacyDefaultSinhalaPrompt(PREVIOUS_DEFAULT_SINHALA_PROMPT)).toBe(true)
    expect(resolveEffectiveAiPrompt('si', PREVIOUS_DEFAULT_SINHALA_PROMPT)).toBe(DEFAULT_AI_PROMPT)

    const custom = 'My custom Sinhala subtitle prompt'
    expect(isLegacyDefaultSinhalaPrompt(custom)).toBe(false)
    expect(resolveEffectiveAiPrompt('si', custom)).toBe(custom)
  })
})
