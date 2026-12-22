import { describe, it, expect } from 'vitest'
import { extractEpisodeInfo, matchVideosWithSubtitles, naturalSortPaths, pickTextTrack } from '../src/renderer/src/utils/batchMatcher'

describe('extractEpisodeInfo', () => {
  it('reads S01E04 and 1x04 styles', () => {
    expect(extractEpisodeInfo('C:/tv/Chernobyl.S01E04.720p.mkv')).toMatchObject({ season: 1, episode: 4 })
    expect(extractEpisodeInfo('Show.1x04.mkv')).toMatchObject({ season: 1, episode: 4 })
  })
})

describe('naturalSortPaths', () => {
  it('sorts episode 2 before episode 10', () => {
    expect(naturalSortPaths(['Show E10.mkv', 'Show E2.mkv'])).toEqual(['Show E2.mkv', 'Show E10.mkv'])
  })
})

describe('matchVideosWithSubtitles', () => {
  it('pairs each episode with its own subtitle', () => {
    const videos = ['D:/tv/Chernobyl.S01E01.mkv', 'D:/tv/Chernobyl.S01E02.mkv']
    const subs = ['D:/tv/Chernobyl.S01E02.en.srt', 'D:/tv/Chernobyl.S01E01.en.srt']
    const pairs = matchVideosWithSubtitles(videos, subs)
    expect(pairs.find((p) => p.videoPath === videos[0])?.subPath).toBe(subs[1])
    expect(pairs.find((p) => p.videoPath === videos[1])?.subPath).toBe(subs[0])
  })
})

describe('pickTextTrack', () => {
  const tracks = [
    { index: 0, language: 'eng', title: '' },
    { index: 1, language: 'spa', title: 'Spanish SDH', isDefault: true }
  ]
  it('prefers the asked language, then the default, then the first track', () => {
    expect(pickTextTrack(tracks, 'eng')?.index).toBe(0)
    expect(pickTextTrack(tracks, 'sdh')?.index).toBe(1)
    expect(pickTextTrack(tracks, 'auto')?.index).toBe(1)
    expect(pickTextTrack([tracks[0]], 'fre')?.index).toBe(0)
  })
})
