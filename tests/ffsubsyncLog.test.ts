import { describe, it, expect, vi } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false } }))
import { SCORE_REGEX, OFFSET_SEC_REGEX, SPLIT_SEG_REGEX } from '../src/main/syncEngine'

// Real ffsubsync 0.5.1 log lines (as printed with COLUMNS=1000, i.e. unwrapped)
describe('ffsubsync log parsing', () => {
  it('reads score, offset and split segments', () => {
    expect('           INFO     score: 48752.950            ffsubsync.py:255'.trim().match(SCORE_REGEX)?.[1]).toBe('48752.950')
    expect('INFO     offset seconds: -8.720             ffsubsync.py:256'.match(OFFSET_SEC_REGEX)?.[1]).toBe('-8.720')
    const seg = 'INFO       12 cue(s) offset -35.600s            split_aligner.py:220'.match(SPLIT_SEG_REGEX)
    expect([seg?.[1], seg?.[2]]).toEqual(['12', '-35.600'])
  })

  it('cannot read a score that the log wrapped onto two lines (why COLUMNS is set)', () => {
    expect('INFO     score:'.match(SCORE_REGEX)).toBeNull()
  })
})
