export type DownloadStatus = 'waiting' | 'resolving' | 'downloading' | 'saving' | 'paused' | 'error' | 'completed'

export interface DownloadTask {
  id: string
  musicInfo: LX.Music.MusicInfoOnline
  quality: LX.Quality
  status: DownloadStatus
  directory?: string
  bytesWritten: number
  contentLength: number
  createdAt: number
  error?: string
  fileName?: string
  filePath?: string
}

export interface DownloadResult {
  fileName: string
  filePath: string
  bytesWritten: number
}

export interface DownloadSession {
  isCanceled: () => boolean
  onCancel: (handler: () => void) => () => void
  update: (status: 'resolving' | 'downloading' | 'saving', bytesWritten?: number, contentLength?: number) => void
}
