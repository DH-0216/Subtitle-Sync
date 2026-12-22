import { describe, it, expect, afterAll } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import { join } from 'path'
import {
  isNonDialogueCue,
  parseSrt,
  writeSrt,
  parseSrtTimestamp,
  formatSrtTimestamp,
  readSubtitleFile,
  decodeUtf8OrLegacy,
  assToSrtText,
  sanitizeOutputSrt
} from '../src/main/srtTools'
import { buildSyncedSubtitlePath } from '../src/shared/syncModes'

const tmpDir = fs.mkdtempSync(join(os.tmpdir(), 'srttools_test_'))
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

const SAMPLE = '1\n00:00:01,000 --> 00:00:02,500\nHello there\n\n2\n00:00:03,000 --> 00:00:04,000\nLine one\nLine two\n'

describe('timestamps', () => {
  it('parses comma and dot milliseconds', () => {
    expect(parseSrtTimestamp('01:02:03,456')).toBe(3723456)
    expect(parseSrtTimestamp('00:00:01.5')).toBe(1500)
    expect(parseSrtTimestamp('01:02.500')).toBe(62500) // WebVTT without hours
  })
  it('formats and clamps negatives to zero', () => {
    expect(formatSrtTimestamp(3723456)).toBe('01:02:03,456')
    expect(formatSrtTimestamp(-20)).toBe('00:00:00,000')
  })
})

describe('parseSrt / writeSrt', () => {
  it('parses cues including multi-line text', () => {
    const cues = parseSrt(SAMPLE)
    expect(cues).toHaveLength(2)
    expect(cues[1]).toMatchObject({ startMs: 3000, endMs: 4000, text: 'Line one\nLine two' })
  })
  it('round-trips through writeSrt', () => {
    const cues = parseSrt(SAMPLE)
    expect(parseSrt(writeSrt(cues))).toEqual(cues)
  })
  it('handles CRLF and a BOM', () => {
    expect(parseSrt('\uFEFF' + SAMPLE.replace(/\n/g, '\r\n'))).toHaveLength(2)
  })
})

describe('readSubtitleFile encodings', () => {
  const write = (name: string, buf: Buffer) => {
    const p = join(tmpDir, name)
    fs.writeFileSync(p, buf)
    return p
  }
  const text = '1\n00:00:01,000 --> 00:00:02,000\nCafé déjà vu — ¿qué?\n'

  it('reads UTF-8 with and without BOM', () => {
    expect(readSubtitleFile(write('u8.srt', Buffer.from(text, 'utf8')))).toBe(text)
    expect(readSubtitleFile(write('u8bom.srt', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])))).toBe(text)
  })
  it('reads UTF-16 LE with BOM', () => {
    expect(readSubtitleFile(write('u16.srt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])))).toBe(text)
  })
  it('reads a Windows-1252 file without turning accents into U+FFFD', () => {
    // "Café déjà" in windows-1252: é = 0xE9, à = 0xE0
    const cp1252 = Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x20, 0x64, 0xe9, 0x6a, 0xe0])
    expect(decodeUtf8OrLegacy(cp1252)).toBe('Café déjà')
    expect(readSubtitleFile(write('cp1252.srt', cp1252))).toBe('Café déjà')
  })
})

describe('assToSrtText', () => {
  const ASS = [
    '[Script Info]',
    'Title: test',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname',
    'Style: Default,Arial',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    'Dialogue: 0,0:00:05.50,0:00:07.00,Default,,0,0,0,,{\\i1}Second{\\i0}, with a comma',
    'Dialogue: 0,0:00:01.00,0:00:02.25,Default,,0,0,0,,First line\\NSecond row',
    'Comment: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,not shown'
  ].join('\r\n')

  it('converts dialogue lines to sorted SRT cues', () => {
    const cues = parseSrt(assToSrtText(ASS))
    expect(cues).toHaveLength(2)
    expect(cues[0]).toMatchObject({ startMs: 1000, endMs: 2250, text: 'First line\nSecond row' })
    expect(cues[1]).toMatchObject({ startMs: 5500, endMs: 7000, text: 'Second, with a comma' })
  })
  it('leaves SRT content untouched', () => {
    expect(assToSrtText(SAMPLE)).toBe(SAMPLE)
  })
})

describe('parseSrt timing repair', () => {
  it('gives a cue that ends before it starts a 2s duration instead of dropping it', () => {
    const cues = parseSrt('1\n00:32:29,500 --> 00:32:27,440\nHello\n')
    expect(cues[0].startMs).toBe(1949500)
    expect(cues[0].endMs).toBe(1951500)
  })
})

describe('isNonDialogueCue', () => {
  it('flags song lyrics and site banners but not dialogue', () => {
    expect(isNonDialogueCue('<font color="#00ff00">♪ If I had a heart ♪</font>')).toBe(true)
    expect(isNonDialogueCue('Subtitles from www.baiscopelk.com')).toBe(true)
    expect(isNonDialogueCue('Sit down, Kalf.')).toBe(false)
  })
})

describe('parseSrt timing repair cap', () => {
  it('never stretches a repaired cue past the next cue', () => {
    const cues = parseSrt('1\n00:00:10,000 --> 00:00:09,000\nA\n\n2\n00:00:11,000 --> 00:00:12,000\nB\n')
    expect(cues[0].endMs).toBe(11000)
  })
})

describe('sanitizeOutputSrt', () => {
  it('keeps an overlapping sign caption at full length and leaves simultaneous lines in place', () => {
    const file = join(tmpDir, 'overlap.srt')
    fs.writeFileSync(
      file,
      '1\n00:00:12,000 --> 00:00:14,000\nTalk\n\n2\n00:00:10,000 --> 00:00:40,000\nSIGN\n\n3\n00:00:12,000 --> 00:00:13,500\nOther\n\n4\n00:00:50,000 --> 00:00:49,000\nGone\n'
    )
    expect(sanitizeOutputSrt(file)).toBe(true)
    const cues = parseSrt(fs.readFileSync(file, 'utf-8'))
    expect(cues.map((c) => [c.text, c.startMs, c.endMs])).toEqual([
      ['SIGN', 10000, 40000],
      ['Talk', 12000, 14000],
      ['Other', 12000, 13500],
      // parseSrt repairs the inverted cue to 2s, so it is kept, not dropped
      ['Gone', 50000, 52000]
    ])
  })
})

describe('buildSyncedSubtitlePath', () => {
  it('writes Split and Smart output as .srt whatever the input format', () => {
    expect(buildSyncedSubtitlePath('C:\\m\\Show.ass', 'Smart')).toBe('C:\\m\\Show.smart.aud.synced.srt')
    expect(buildSyncedSubtitlePath('C:\\m\\Show.vtt', 'Split sync')).toBe('C:\\m\\Show.splitsync.aud.synced.srt')
    expect(buildSyncedSubtitlePath('C:\\m\\Show.ass', 'Split sync')).toBe('C:\\m\\Show.splitsync.aud.synced.srt')
    expect(buildSyncedSubtitlePath('C:\\m\\Show.ass', 'Standard')).toBe('C:\\m\\Show.standard.aud.synced.ass')
  })
})
