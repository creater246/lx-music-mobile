import RNFS from 'react-native-fs'
import { toByteArray } from 'react-native-quick-base64'
import { handleGetOnlineMusicUrl } from '@/core/music/utils'
import { downloadFile, stopDownload, temporaryDirectoryPath } from '@/utils/fs'
import { saveDownloadFile } from '@/utils/downloadFiles'
import { detectAudioFormat, downloadFileName, isRejectedContentType, matchesLosslessQuality } from './helpers'
import type { DownloadResult, DownloadSession, DownloadTask } from './types'

const CACHE_PATH = `${temporaryDirectoryPath}/lx-downloads-v1`
const TEMP_NAME = /^lx-\d+-\d+-[a-z0-9]+\.part$/
let cacheReady: Promise<void> | undefined
let tempSequence = 0

export const prepareDownloadCache = async() => {
  if (!cacheReady) {
    cacheReady = (async() => {
      await RNFS.mkdir(CACHE_PATH)
      const entries = await RNFS.readDir(CACHE_PATH)
      // This is an app-owned cache namespace. Never use task-provided paths or recursive directory removal.
      await Promise.all(entries.filter(entry => entry.isFile() && TEMP_NAME.test(entry.name) && entry.path === `${CACHE_PATH}/${entry.name}`).map(async entry => RNFS.unlink(entry.path)))
    })().catch((error: unknown) => {
      cacheReady = undefined
      throw error
    })
  }
  return cacheReady
}

const assertActive = (session: DownloadSession) => {
  if (session.isCanceled()) throw new Error('Download canceled')
}

const resolveUrl = async(task: DownloadTask, session: DownloadSession) => {
  let removeCancelListener = () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const interrupted = new Promise<never>((resolve, reject) => {
      removeCancelListener = session.onCancel(() => { reject(new Error('Download canceled')) })
      timer = setTimeout(() => { reject(new Error(global.i18n.t('download_error_timeout'))) }, 30_000)
    })
    const response = await Promise.race([
      handleGetOnlineMusicUrl({
        musicInfo: task.musicInfo,
        quality: task.quality,
        isRefresh: true,
        allowToggleSource: false,
        onToggleSource: () => {},
      }),
      interrupted,
    ])
    assertActive(session)
    if (!/^https?:\/\/[^\s]+$/i.test(response.url)) throw new Error(global.i18n.t('download_error_url'))
    return response.url
  } finally {
    removeCancelListener()
    if (timer) clearTimeout(timer)
  }
}

export const runDownload = async(task: DownloadTask, session: DownloadSession): Promise<DownloadResult> => {
  const url = await resolveUrl(task, session)
  await prepareDownloadCache()
  assertActive(session)
  const tempPath = `${CACHE_PATH}/lx-${Date.now()}-${++tempSequence}-${Math.random().toString(36).slice(2) || '0'}.part`
  let jobId: number | undefined
  let finished = false
  let expectedLength = 0
  let responseError: Error | undefined
  const removeCancelListener = session.onCancel(() => {
    if (jobId != null && !finished) stopDownload(jobId)
  })
  try {
    assertActive(session)
    session.update('downloading', 0, 0)
    const download = downloadFile(url, tempPath, {
      connectionTimeout: 15_000,
      readTimeout: 30_000,
      progressInterval: 250,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/79.0.3945.79 Mobile Safari/537.36',
        'Accept-Encoding': 'identity',
      },
      begin: response => {
        if (finished || session.isCanceled()) return
        expectedLength = Math.max(0, response.contentLength)
        const contentType = Object.entries(response.headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1] ?? ''
        if (response.statusCode !== 200) responseError = new Error(`HTTP ${response.statusCode}`)
        else if (isRejectedContentType(String(contentType))) responseError = new Error(global.i18n.t('download_error_content'))
        if (responseError) {
          if (jobId != null) stopDownload(jobId)
          return
        }
        session.update('downloading', 0, expectedLength)
      },
      progress: progress => {
        if (finished || responseError != null || session.isCanceled()) return
        session.update('downloading', progress.bytesWritten, Math.max(0, progress.contentLength))
      },
    })
    jobId = download.jobId
    const result = await download.promise.catch((error: unknown) => { throw responseError ?? error })
    // RNFS can still deliver progress events after resolving; they cannot reopen the saving/cancel window.
    finished = true
    assertActive(session)
    if (responseError) throw responseError
    if (result.statusCode !== 200) throw new Error(`HTTP ${result.statusCode}`)
    const fileStat = await RNFS.stat(tempPath)
    const size = Number(fileStat.size)
    if (size < 128 || size !== result.bytesWritten || (expectedLength > 0 && size !== expectedLength)) {
      throw new Error(global.i18n.t('download_error_incomplete'))
    }
    const header = toByteArray(await RNFS.read(tempPath, Math.min(size, 4096), 0, 'base64'))
    const format = detectAudioFormat(header)
    if (!format) throw new Error(global.i18n.t('download_error_content'))
    if (!matchesLosslessQuality(task.quality, format)) throw new Error(global.i18n.t('download_error_quality'))
    assertActive(session)
    session.update('saving', size, size)
    // Export cannot be canceled half way. The native method owns and cleans only its newly created target.
    const saved = await saveDownloadFile(tempPath, downloadFileName(task.musicInfo, format.extension), format.mimeType, task.directory)
    return { fileName: saved.fileName, filePath: saved.path, bytesWritten: size }
  } finally {
    finished = true
    removeCancelListener()
    // RNFS's promise settles after its writer closes. Never remove a file still being downloaded.
    await RNFS.unlink(tempPath).catch(() => {})
  }
}
