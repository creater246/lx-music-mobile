import type { DownloadTask } from './types'

export const DOWNLOAD_QUALITIES: LX.Quality[] = ['flac24bit', 'flac', 'ape', 'wav', '320k', '192k', '128k']
const SOURCES = new Set(['kw', 'kg', 'tx', 'wy', 'mg'])
const STATUSES = new Set(['waiting', 'resolving', 'downloading', 'saving', 'paused', 'error', 'completed'])

// IDs are namespaced by source and quality: equal IDs on different services are different songs.
export const downloadTaskId = (musicInfo: LX.Music.MusicInfoOnline, quality: LX.Quality) => JSON.stringify([musicInfo.source, musicInfo.id, quality])

export const availableDownloadQualities = (musicInfo: LX.Music.MusicInfoOnline, supported: LX.Quality[] = []) => {
  return DOWNLOAD_QUALITIES.filter(quality => supported.includes(quality) && musicInfo.meta._qualitys[quality] != null)
}

export const downloadFileName = (musicInfo: LX.Music.MusicInfoOnline, extension: string) => {
  // Leave room for an extension and collision suffix even with four-byte UTF-8 characters.
  const safeName = Array.from(`${musicInfo.name} - ${musicInfo.singer}`, char => {
    const code = char.charCodeAt(0)
    return code < 32 || code === 127 ? '_' : char
  }).join('').replace(/[/\\:*?"<>|]/g, '_').trim()
  const name = Array.from(safeName).slice(0, 48).join('').replace(/[. ]+$/, '')
  return `${name || 'Music'}.${extension}`
}

export interface AudioFormat {
  extension: string
  mimeType: string
}

/** Recognize the actual container, rather than guessing a file extension from the requested bitrate. */
export const detectAudioFormat = (bytes: Uint8Array): AudioFormat | null => {
  const textAt = (offset: number, text: string) => text.split('').every((char, i) => bytes[offset + i] === char.charCodeAt(0))
  if (textAt(0, 'fLaC')) return { extension: 'flac', mimeType: 'audio/flac' }
  if (textAt(0, 'MAC ')) return { extension: 'ape', mimeType: 'audio/x-ape' }
  if (textAt(0, 'RIFF') && textAt(8, 'WAVE')) return { extension: 'wav', mimeType: 'audio/wav' }
  if (textAt(0, 'OggS')) return { extension: 'ogg', mimeType: 'audio/ogg' }
  if (textAt(4, 'ftyp')) return { extension: 'm4a', mimeType: 'audio/mp4' }
  if (textAt(0, 'ID3') && bytes.length >= 10 && bytes[3] >= 2 && bytes[3] <= 4 && bytes.slice(6, 10).every(value => value < 128)) {
    return { extension: 'mp3', mimeType: 'audio/mpeg' }
  }
  if (bytes.length >= 7 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0 && ((bytes[2] >> 2) & 0xf) < 13) {
    return { extension: 'aac', mimeType: 'audio/aac' }
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 &&
    ((bytes[1] >> 3) & 3) !== 1 && ((bytes[1] >> 1) & 3) !== 0 &&
    (bytes[2] >> 4) > 0 && (bytes[2] >> 4) < 15 && ((bytes[2] >> 2) & 3) !== 3) {
    return { extension: 'mp3', mimeType: 'audio/mpeg' }
  }
  return null
}

export const isRejectedContentType = (type: string) => /(?:^text\/|json|xml|html|mpegurl|dash\+xml)/i.test(type)

export const matchesLosslessQuality = (quality: LX.Quality, format: AudioFormat) => {
  const expected = quality === 'flac24bit' ? 'flac' : quality
  return !['flac', 'ape', 'wav'].includes(expected) || format.extension === expected
}

/** Treat interrupted transfers as paused; no automatic network traffic after restarting the app. */
export const restoreDownloadTasks = (value: unknown): DownloadTask[] => {
  if (value == null) return []
  if (!Array.isArray(value)) throw new Error('Invalid saved download list')
  const tasks: DownloadTask[] = []
  const ids = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const task = item as DownloadTask
    const musicInfo = task.musicInfo
    if (!musicInfo || !SOURCES.has(musicInfo.source) || typeof musicInfo.id !== 'string' ||
      typeof musicInfo.name !== 'string' || typeof musicInfo.singer !== 'string' || !musicInfo.meta?._qualitys ||
      !DOWNLOAD_QUALITIES.includes(task.quality) || !STATUSES.has(task.status) ||
      task.id !== downloadTaskId(musicInfo, task.quality) || ids.has(task.id)) continue
    ids.add(task.id)
    const completed = task.status === 'completed' && typeof task.filePath === 'string' && task.filePath.length > 0
    tasks.push({
      id: task.id,
      musicInfo,
      quality: task.quality,
      status: completed ? 'completed' : task.status === 'error' ? 'error' : 'paused',
      directory: typeof task.directory === 'string' ? task.directory : undefined,
      createdAt: Number.isFinite(task.createdAt) ? task.createdAt : Date.now(),
      bytesWritten: completed && Number.isFinite(task.bytesWritten) ? Math.max(0, task.bytesWritten) : 0,
      contentLength: completed && Number.isFinite(task.contentLength) ? Math.max(0, task.contentLength) : 0,
      error: task.status === 'error' && typeof task.error === 'string' ? task.error : undefined,
      fileName: completed && typeof task.fileName === 'string' ? task.fileName : undefined,
      filePath: completed ? task.filePath : undefined,
    })
  }
  return tasks
}
