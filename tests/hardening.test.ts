import { describe, it, expect, vi, afterAll } from 'vitest'
import * as fs from 'fs'
import { execFileSync } from 'child_process'
import * as os from 'os'
import { join, dirname } from 'path'

// '&' and '!' are the characters cmd.exe would act on in an update path
const root = fs.mkdtempSync(join(os.tmpdir(), 'subsync-hard&en!-'))
vi.mock('electron', () => ({ app: { on: () => {}, getPath: () => root, getAppPath: () => root, isPackaged: false } }))
vi.mock('electron-updater', () => ({ autoUpdater: { on: () => {}, removeAllListeners: () => {} }, CancellationToken: class {} }))

const { buildDefaultSrtOutputPath } = await import('../src/main/extractorEngine')
const { getWhisperModelPath } = await import('../src/main/services/whisperModelManager')
const { runScriptAfterExit, launchInstallerAfterExit } = await import('../src/main/updater')
const { findBinary, isSupportedContainer } = await import('../src/main/media')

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

  it('finds a user model whose name has spaces and brackets', () => {
    const file = join(root, 'models', 'ggml-my model (1).bin')
    fs.mkdirSync(dirname(file), { recursive: true })
    fs.writeFileSync(file, '')
    expect(getWhisperModelPath('my model (1)')).toBe(file)
  })

  // Needs a real ffmpeg (bin/ or PATH); skipped where there is none
  it.runIf(findBinary('ffmpeg'))('rejects a manifest that only looks like a video', async () => {
    const real = join(root, 'real.mkv')
    execFileSync(findBinary('ffmpeg') as string, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=d=1', real])
    const fake = join(root, 'fake.mp4')
    fs.writeFileSync(
      fake,
      '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">' +
        '<Period><AdaptationSet mimeType="video/webm"><Representation id="1" bandwidth="1000"><BaseURL>real.mkv</BaseURL></Representation></AdaptationSet></Period></MPD>'
    )
    expect(await isSupportedContainer(real)).toBe(true)
    expect(await isSupportedContainer(fake)).toBe(false)
  }, 30_000)

  it.runIf(process.platform === 'win32')('update script copies between paths that hold & and !', async () => {
    const src = join(root, 'new & !app!.txt')
    const dst = join(root, 'old & !app!.txt')
    fs.writeFileSync(src, 'new')
    runScriptAfterExit('t.bat', ['copy /y "%UPDATE_SRC%" "%UPDATE_DST%" >nul'], { APP_PID: '999999999', UPDATE_SRC: src, UPDATE_DST: dst })
    await vi.waitFor(() => expect(fs.readFileSync(dst, 'utf-8')).toBe('new'), { timeout: 25_000, interval: 500 })
  }, 30_000)

  it.runIf(process.platform === 'win32')('restart steps run the installer, delete it and start the app', async () => {
    // Batch stand-ins for the .exe files. 'start' runs a .bat through cmd /K, which cannot take '&' in its path
    const dir = fs.mkdtempSync(join(os.tmpdir(), 'subsync-restart-'))
    const log = join(dir, 'steps.log')
    const installer = join(dir, 'setup !1!.bat')
    const appExe = join(dir, 'app !1!.bat')
    fs.writeFileSync(installer, `@echo installed>>"${log}"\r\n@exit\r\n`)
    fs.writeFileSync(appExe, `@echo started>>"${log}"\r\n@exit\r\n`)
    // The script waits for this PID to exit: give it one that does not exist
    const pid = process.pid
    Object.defineProperty(process, 'pid', { value: 999999999, configurable: true })
    try {
      launchInstallerAfterExit(installer, appExe)
    } finally {
      Object.defineProperty(process, 'pid', { value: pid, configurable: true })
    }
    await vi.waitFor(() => expect(fs.readFileSync(log, 'utf-8')).toMatch(/installed\s+started/), { timeout: 25_000, interval: 500 })
    expect(fs.existsSync(installer)).toBe(false)
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }, 30_000)
})
