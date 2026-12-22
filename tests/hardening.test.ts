import { describe, it, expect, vi, afterAll } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import { join, dirname } from 'path'

// '&' and '!' are the characters cmd.exe would act on in an update path
const root = fs.mkdtempSync(join(os.tmpdir(), 'subsync-hard&en!-'))
vi.mock('electron', () => ({ app: { on: () => {}, getPath: () => root, getAppPath: () => root, isPackaged: false } }))
vi.mock('electron-updater', () => ({ autoUpdater: { on: () => {}, removeAllListeners: () => {} }, CancellationToken: class {} }))

const { buildDefaultSrtOutputPath } = await import('../src/main/extractorEngine')
const { getWhisperModelPath } = await import('../src/main/services/whisperModelManager')
const { runScriptAfterExit } = await import('../src/main/updater')

afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }))

describe('hardening', () => {
  it('keeps a crafted track language inside the output folder', () => {
    const track = { index: 0, streamIndex: 2, codec: 'subrip', language: 'x\\..\\..\\evil', title: '', isDefault: false, isForced: false, isText: true }
    const out = buildDefaultSrtOutputPath(join(root, 'movie.mkv'), track)
    expect(dirname(out)).toBe(root)
    expect(out.endsWith('movie.extracted.track1.srt')).toBe(true)
  })

  it('rejects model names that are paths', () => {
    fs.writeFileSync(join(root, 'x.bin'), '')
    expect(getWhisperModelPath('../x.bin')).toBeNull()
    expect(getWhisperModelPath('a?/../x.bin')).toBeNull()
  })

  it.runIf(process.platform === 'win32')('update script copies between paths that hold & and !', async () => {
    const src = join(root, 'new & !app!.txt')
    const dst = join(root, 'old & !app!.txt')
    fs.writeFileSync(src, 'new')
    runScriptAfterExit('t.bat', ['copy /y "%UPDATE_SRC%" "%UPDATE_DST%" >nul'], { APP_PID: '999999999', UPDATE_SRC: src, UPDATE_DST: dst })
    await vi.waitFor(() => expect(fs.readFileSync(dst, 'utf-8')).toBe('new'), { timeout: 25_000, interval: 500 })
  }, 30_000)
})
