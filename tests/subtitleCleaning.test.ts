import { describe, it, expect } from 'vitest'
import { cleanSdhFromCues, SrtCue } from '../src/main/srtTools'
import { needsAiTranslation } from '../src/shared/translationPrompts'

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
