import AsyncStorage from '@react-native-async-storage/async-storage'
import { storageDataPrefix } from '@/config/constant'
import { getData, saveData } from '@/plugins/storage'
import type { DownloadTask } from './types'

let activeSlot: 'a' | 'b' = 'b'

export const loadDownloadTasks = async(): Promise<unknown> => {
  const pointer = await AsyncStorage.getItem(storageDataPrefix.downloadTasks)
  if (pointer == null) return []
  if (pointer !== 'a' && pointer !== 'b') throw new Error('Invalid saved download snapshot')
  const tasks = await getData(`${storageDataPrefix.downloadTasks}:${pointer}`)
  if (!Array.isArray(tasks)) throw new Error('Saved download snapshot is missing or damaged')
  activeSlot = pointer
  return tasks
}

export const saveDownloadTasks = async(tasks: DownloadTask[]) => {
  const nextSlot = activeSlot === 'a' ? 'b' : 'a'
  // saveData replaces chunked values by removing them first. Write to the inactive slot,
  // then atomically change the small pointer, keeping the previous committed list intact.
  await saveData(`${storageDataPrefix.downloadTasks}:${nextSlot}`, tasks)
  await AsyncStorage.setItem(storageDataPrefix.downloadTasks, nextSlot)
  // All writes are serialized by DownloadManager.enqueueWrite.
  // eslint-disable-next-line require-atomic-updates
  activeSlot = nextSlot
}
