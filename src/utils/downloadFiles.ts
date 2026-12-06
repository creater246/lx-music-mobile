import { NativeModules } from 'react-native'

export interface SavedDownloadFile {
  path: string
  fileName: string
}

interface DownloadFilesModule {
  saveDownloadFile: (tempPath: string, fileName: string, mimeType: string, directory: string) => Promise<SavedDownloadFile>
  getDownloadDirectory: () => Promise<string>
}

const getNativeModule = (): DownloadFilesModule => {
  const utils = NativeModules.UtilsModule as Partial<DownloadFilesModule> | undefined
  if (typeof utils?.saveDownloadFile !== 'function' || typeof utils?.getDownloadDirectory !== 'function') {
    throw new Error('下载文件存储需要重新构建并安装 APK；当前 APK 缺少原生下载接口，仅更新 JS/OTA 无法启用。')
  }
  return utils as DownloadFilesModule
}

// The caller owns tempPath and removes it after saving or cancelling a download.
// directory is empty for app-specific external Music, or a persisted SAF tree URI.
// SAF providers may expose the new document during copying; await this promise before using it.
export const saveDownloadFile = async(tempPath: string, fileName: string, mimeType: string, directory?: string): Promise<SavedDownloadFile> => {
  return getNativeModule().saveDownloadFile(tempPath, fileName, mimeType, directory ?? '')
}

export const getDownloadDirectory = async(): Promise<string> => {
  return getNativeModule().getDownloadDirectory()
}
