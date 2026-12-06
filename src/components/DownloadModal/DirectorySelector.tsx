import { useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import Button from '@/components/common/Button'
import Text from '@/components/common/Text'
import { useI18n } from '@/lang'
import { useTheme } from '@/store/theme/hook'
import { getDownloadDirectory } from '@/utils/downloadFiles'
import { selectManagedFolder } from '@/utils/fs'
import { createStyle, toast } from '@/utils/tools'
import { getDownloadDirectoryPreference, setDownloadDirectoryPreference, subscribeDownloadDirectoryPreference } from './directory'

export default ({ disabled = false, onBusyChange }: { disabled?: boolean, onBusyChange?: (busy: boolean) => void }) => {
  const t = useI18n()
  const theme = useTheme()
  const [directory, setDirectory] = useState<string>()
  const [defaultDirectory, setDefaultDirectory] = useState('')
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  useEffect(() => {
    let active = true
    let updated = false
    setLoading(true)
    setLoadError('')
    const unsubscribe = subscribeDownloadDirectoryPreference(directory => {
      updated = true
      setDirectory(directory)
    })
    void Promise.allSettled([getDownloadDirectoryPreference(), getDownloadDirectory()]).then(([directory, defaultDirectory]) => {
      if (!active) return
      if (directory.status == 'fulfilled' && !updated) setDirectory(directory.value)
      if (defaultDirectory.status == 'fulfilled') setDefaultDirectory(defaultDirectory.value)
      const failure = directory.status == 'rejected' ? directory : defaultDirectory.status == 'rejected' ? defaultDirectory : undefined
      if (failure) {
        const error: unknown = failure.reason
        const message = t('download_action_failed', { msg: error instanceof Error ? error.message : String(error) })
        setLoadError(message)
        toast(message, 'long')
      }
      setLoading(false)
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [t])

  useEffect(() => { onBusyChange?.(loading || busy) }, [loading, busy, onBusyChange])

  const handleSelect = async() => {
    if (busyRef.current || disabled || loading) return
    busyRef.current = true
    setBusy(true)
    try {
      const directory = await selectManagedFolder(true)
      if (directory) await setDownloadDirectoryPreference(directory.path)
    } catch (error: unknown) {
      toast(t('download_action_failed', { msg: error instanceof Error ? error.message : String(error) }), 'long')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const handleReset = async() => {
    if (busyRef.current || disabled || loading) return
    busyRef.current = true
    setBusy(true)
    try {
      await setDownloadDirectoryPreference()
    } catch (error: unknown) {
      toast(t('download_action_failed', { msg: error instanceof Error ? error.message : String(error) }), 'long')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  let path = directory ?? defaultDirectory
  try {
    path = decodeURIComponent(path)
  } catch {}

  return (
    <View style={styles.container}>
      <Text size={13}>{t('download_directory')}{directory ? '' : ` · ${t('download_directory_default')}`}</Text>
      <Text size={11} color={theme['c-font-label']} selectable style={styles.path}>{path || (loading ? t('list_loading') : loadError)}</Text>
      <View style={styles.buttons}>
        <Button style={{ ...styles.button, backgroundColor: theme['c-button-background'] }} disabled={disabled || busy || loading} onPress={handleSelect}>
          <Text size={12} color={theme['c-button-font']}>{t('download_directory_choose')}</Text>
        </Button>
        {directory ? <Button style={styles.button} disabled={disabled || busy || loading} onPress={handleReset}>
          <Text size={12} color={theme['c-primary']}>{t('download_directory_reset')}</Text>
        </Button> : null}
      </View>
      <Text size={11} color={theme['c-font-label']}>{t('download_directory_tip')}</Text>
    </View>
  )
}

const styles = createStyle({
  container: {
    paddingVertical: 8,
  },
  path: {
    marginTop: 4,
    marginBottom: 6,
  },
  buttons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginBottom: 6,
  },
  button: {
    borderRadius: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginRight: 8,
    marginBottom: 2,
  },
})
