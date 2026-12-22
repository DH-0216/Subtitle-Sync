import * as fs from 'fs'
import * as https from 'https'
import { APP_VERSION } from '@shared/version'

export interface DownloadProgress {
  percent: number
  downloaded: number
  total: number
  speed: string
}

export function isHttpsUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Streams `url` (following up to 5 redirects) into `partPath`. Resolves once the whole file is on disk;
 * on any failure, stall (30s without data) or abort the part file is deleted and the promise rejects.
 */
export function downloadToFile(
  url: string,
  partPath: string,
  opts: {
    onProgress: (progress: DownloadProgress) => void
    signal?: AbortSignal
    isAllowedUrl?: (url: string) => boolean
  }
): Promise<void> {
  const isAllowedUrl = opts.isAllowedUrl ?? isHttpsUrl
  return new Promise((resolve, reject) => {
    let fileStream: fs.WriteStream | null = null
    let settled = false
    const fail = (err: Error) => {
      if (settled) return
      settled = true
      fileStream?.destroy()
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath)
      } catch {}
      reject(opts.signal?.aborted ? new Error('Download cancelled by user.') : err)
    }

    try {
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath)
    } catch {}

    const executeRequest = (currentUrl: string, redirectCount = 0) => {
      if (opts.signal?.aborted) return fail(new Error('Download cancelled by user.'))
      if (redirectCount > 5) return fail(new Error('Too many redirects while downloading.'))
      if (!isAllowedUrl(currentUrl)) return fail(new Error('Blocked download from an untrusted or non-HTTPS URL.'))

      const req = https.get(
        currentUrl,
        { headers: { 'User-Agent': `SubtitleSyncStudio/${APP_VERSION}` }, signal: opts.signal },
        (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume()
            executeRequest(new URL(res.headers.location, currentUrl).toString(), redirectCount + 1)
            return
          }
          if (res.statusCode !== 200) {
            res.resume()
            fail(new Error(`Download failed (HTTP ${res.statusCode})`))
            return
          }

          res.on('error', fail)
          res.on('aborted', () => fail(new Error('Download was interrupted. Please try again.')))

          const totalBytes = parseInt(res.headers['content-length'] || '0', 10)
          let downloadedBytes = 0
          let lastTime = Date.now()
          let lastBytes = 0
          let speed = '0.0 MB/s'
          fileStream = fs.createWriteStream(partPath)
          fileStream.on('error', fail)

          res.on('data', (chunk: Buffer) => {
            downloadedBytes += chunk.length
            const now = Date.now()
            const seconds = (now - lastTime) / 1000
            if (seconds >= 0.5) {
              speed = `${((downloadedBytes - lastBytes) / seconds / (1024 * 1024)).toFixed(1)} MB/s`
              lastTime = now
              lastBytes = downloadedBytes
            }
            opts.onProgress({
              percent: totalBytes > 0 ? (downloadedBytes / totalBytes) * 100 : 0,
              downloaded: downloadedBytes,
              total: totalBytes,
              speed
            })
          })

          res.pipe(fileStream)
          fileStream.on('finish', () => {
            fileStream?.close(() => {
              if (settled) return
              if (opts.signal?.aborted) return fail(new Error('Download cancelled by user.'))
              if (totalBytes > 0 && downloadedBytes !== totalBytes) {
                return fail(new Error('Download was incomplete. Please try again.'))
              }
              settled = true
              resolve()
            })
          })
        }
      )
      req.setTimeout(30_000, () => req.destroy(new Error('Download timed out (no data for 30s).')))
      req.on('error', fail)
    }

    executeRequest(url)
  })
}
