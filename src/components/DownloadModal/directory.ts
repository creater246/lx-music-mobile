import { getData, saveData } from '@/plugins/storage'

const directoryKey = '@download_directory_v1'
type DirectoryListener = (directory: string | undefined) => void
const listeners = new Set<DirectoryListener>()

export const getDownloadDirectoryPreference = async(): Promise<string | undefined> => {
  const directory = await getData<unknown>(directoryKey)
  return typeof directory == 'string' && directory ? directory : undefined
}

export const setDownloadDirectoryPreference = async(directory?: string) => {
  await saveData(directoryKey, directory ?? '')
  for (const listener of listeners) listener(directory)
}

export const subscribeDownloadDirectoryPreference = (listener: DirectoryListener) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
