import { availableDownloadQualities } from './helpers'
import { DownloadManager } from './manager'
import { loadDownloadTasks, saveDownloadTasks } from './storage'
import { prepareDownloadCache, runDownload } from './transfer'
import { log } from '@/utils/log'
import { toast } from '@/utils/tools'

export const getAvailableDownloadQualities = (musicInfo: LX.Music.MusicInfoOnline): LX.Quality[] => {
  return availableDownloadQualities(musicInfo, global.lx.qualityList[musicInfo.source])
}

let lastStorageTip = 0
export const downloadManager = new DownloadManager({
  load: async() => {
    const tasks = await loadDownloadTasks()
    await prepareDownloadCache()
    return tasks
  },
  save: saveDownloadTasks,
  qualities: getAvailableDownloadQualities,
  run: async(task, session) => {
    if (!getAvailableDownloadQualities(task.musicInfo).includes(task.quality)) {
      throw new Error(global.i18n.t('download_error_no_quality'))
    }
    return runDownload(task, session)
  },
  onPersistenceError: error => {
    log.error('Download list could not be saved:', error)
    if (Date.now() - lastStorageTip > 10_000) {
      lastStorageTip = Date.now()
      toast(global.i18n.t('download_error_storage'))
    }
  },
})

export const initDownloads = downloadManager.init
export const addDownloads = downloadManager.add
export const pauseDownload = downloadManager.pause
export const resumeDownload = downloadManager.resume
export const removeDownload = downloadManager.remove
export const pauseAllDownloads = downloadManager.pauseAll
export const resumeAllDownloads = downloadManager.resumeAll
