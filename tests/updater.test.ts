import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({ app: { on: () => {}, getPath: () => '' } }))
vi.mock('electron-updater', () => ({ autoUpdater: { on: () => {}, removeAllListeners: () => {} }, CancellationToken: class {} }))

const { parseLatestYml, parseChecksums, isAllowedUpdateUrl } = await import('../src/main/updater')

const HASH_A = 'a'.repeat(64)
const HASH_B = 'B'.repeat(64)

describe('updater parsing', () => {
  it('reads version, installer path, size and date from electron-builder latest.yml', () => {
    const yml = [
      'version: 2.5.0',
      'files:',
      '  - url: SubtitleSync-Setup.exe',
      '    sha512: abc==',
      '    size: 151234567',
      "path: SubtitleSync-Setup.exe",
      'sha512: abc==',
      "releaseDate: '2026-12-01T10:00:00.000Z'"
    ].join('\n')
    expect(parseLatestYml(yml)).toEqual({
      version: '2.5.0',
      path: 'SubtitleSync-Setup.exe',
      releaseDate: '2026-12-01T10:00:00.000Z',
      size: 151234567,
      sha512: 'abc=='
    })
    expect(parseLatestYml('no version here')).toBeNull()
  })

  it('maps SHA256SUMS lines (text and *binary forms, sub-folders) to lower-case names and hashes', () => {
    const sums = parseChecksums(`# checksums\r\n${HASH_A}  SubtitleSync-Setup.exe\r\n${HASH_B} *dist/SubtitleSync-Portable.exe\r\nnot a line\n`)
    expect(sums.get('subtitlesync-setup.exe')).toBe(HASH_A)
    expect(sums.get('subtitlesync-portable.exe')).toBe(HASH_B.toLowerCase())
    expect(sums.get('dist/subtitlesync-portable.exe')).toBe(HASH_B.toLowerCase())
    expect(sums.size).toBe(3)
  })

  it('only allows HTTPS downloads from GitHub', () => {
    expect(isAllowedUpdateUrl('https://github.com/DH-0216/Subtitle-Sync/releases/latest/download/SubtitleSync-Setup.exe')).toBe(true)
    expect(isAllowedUpdateUrl('https://objects.githubusercontent.com/abc')).toBe(true)
    expect(isAllowedUpdateUrl('http://github.com/x.exe')).toBe(false)
    expect(isAllowedUpdateUrl('https://github.com.evil.com/x.exe')).toBe(false)
    expect(isAllowedUpdateUrl('https://evilgithubusercontent.com/x.exe')).toBe(false)
    expect(isAllowedUpdateUrl('not a url')).toBe(false)
  })
})
