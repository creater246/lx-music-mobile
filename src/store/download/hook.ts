import { useSyncExternalStore } from 'react'
import { downloadManager } from '@/core/download'

export const useDownloadTasks = () => useSyncExternalStore(downloadManager.subscribe, downloadManager.getSnapshot, downloadManager.getSnapshot)
