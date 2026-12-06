import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { FlatList, View } from 'react-native'
import Button from '@/components/common/Button'
import Text from '@/components/common/Text'
import DirectorySelector from '@/components/DownloadModal/DirectorySelector'
import { initDownloads, pauseAllDownloads, pauseDownload, removeDownload, resumeAllDownloads, resumeDownload } from '@/core/download'
import type { DownloadTask } from '@/core/download/types'
import { useI18n } from '@/lang'
import { useDownloadTasks } from '@/store/download/hook'
import { useTheme } from '@/store/theme/hook'
import { confirmDialog, createStyle, toast } from '@/utils/tools'

const formatBytes = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`
}
const displayPath = (path: string) => {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}
const canPause = (task: DownloadTask) => ['waiting', 'resolving', 'downloading'].includes(task.status)

const TaskItem = memo(({ task, disabled }: { task: DownloadTask, disabled: boolean }) => {
  const t = useI18n()
  const theme = useTheme()
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const progress = task.status == 'completed' ? 1 : task.contentLength > 0 ? Math.min(1, Math.max(0, task.bytesWritten / task.contentLength)) : 0

  const runAction = async(action: () => Promise<void>) => {
    if (busyRef.current || disabled) return
    busyRef.current = true
    setBusy(true)
    try {
      await action()
    } catch (error: unknown) {
      toast(t('download_action_failed', { msg: error instanceof Error ? error.message : String(error) }), 'long')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const handleRemove = async() => runAction(async() => {
    if (!await confirmDialog({ title: t('download_remove_record'), message: t('download_remove_tip', { name: task.musicInfo.name }) })) return
    await removeDownload(task.id)
  })

  return (
    <View style={{ ...styles.task, borderBottomColor: theme['c-border-background'] }}>
      <Text size={15} numberOfLines={1}>{task.musicInfo.name}</Text>
      <Text size={12} color={theme['c-font-label']} numberOfLines={1} style={styles.subtitle}>{task.musicInfo.singer} · {t(`download_quality_${task.quality}`)}</Text>
      <View style={styles.progressText}>
        <Text size={12} color={theme['c-primary']}>{t(`download_status_${task.status}`)}</Text>
        <Text size={11} color={theme['c-font-label']}>
          {formatBytes(task.bytesWritten)}{task.contentLength > 0 ? ` / ${formatBytes(task.contentLength)} · ${Math.floor(progress * 100)}%` : ''}
        </Text>
      </View>
      <View style={{ ...styles.progressTrack, backgroundColor: theme['c-primary-light-100-alpha-100'] }}>
        <View style={{ ...styles.progressFill, backgroundColor: theme['c-primary'], width: `${Math.floor(progress * 100)}%` }} />
      </View>
      {task.error ? <Text size={12} selectable style={styles.detail}>{t('download_task_error', { msg: task.error })}</Text> : null}
      {task.fileName ? <Text size={11} color={theme['c-font-label']} selectable style={styles.detail}>{task.fileName}</Text> : null}
      {task.filePath ? <Text size={11} color={theme['c-font-label']} selectable style={styles.detail}>{t('download_saved_to', { path: displayPath(task.filePath) })}</Text> : null}
      <View style={styles.actions}>
        {canPause(task) ? <Button style={styles.action} disabled={disabled || busy} onPress={async() => runAction(async() => pauseDownload(task.id))}>
          <Text size={12} color={theme['c-primary']}>{t('pause')}</Text>
        </Button> : null}
        {task.status == 'paused' || task.status == 'error' ? <Button style={styles.action} disabled={disabled || busy} onPress={async() => runAction(async() => resumeDownload(task.id))}>
          <Text size={12} color={theme['c-primary']}>{t(task.status == 'error' ? 'download_retry' : 'download_resume')}</Text>
        </Button> : null}
        <Button style={styles.action} disabled={disabled || busy} onPress={handleRemove}>
          <Text size={12} color={theme['c-font-label']}>{t('download_remove_record')}</Text>
        </Button>
      </View>
    </View>
  )
})

export default () => {
  const t = useI18n()
  const theme = useTheme()
  const tasks = useDownloadTasks()
  const allBusyRef = useRef(false)
  const [allBusy, setAllBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  const load = useCallback(async() => {
    setLoading(true)
    setLoadError('')
    try {
      await initDownloads()
    } catch (error: unknown) {
      const message = t('download_action_failed', { msg: error instanceof Error ? error.message : String(error) })
      setLoadError(message)
      toast(message, 'long')
    } finally {
      setLoading(false)
    }
  }, [t])
  useEffect(() => { void load() }, [load])

  const runAllAction = async(action: () => Promise<void>) => {
    if (allBusyRef.current) return
    allBusyRef.current = true
    setAllBusy(true)
    try {
      await action()
    } catch (error: unknown) {
      toast(t('download_action_failed', { msg: error instanceof Error ? error.message : String(error) }), 'long')
    } finally {
      allBusyRef.current = false
      setAllBusy(false)
    }
  }

  return (
    <View style={styles.container}>
      <View style={{ ...styles.toolbar, borderBottomColor: theme['c-border-background'] }}>
        <Text size={16} style={styles.title}>{t('nav_download')} · {tasks.length}</Text>
        <View style={styles.toolbarActions}>
          <Button style={styles.action} disabled={loading || allBusy || !tasks.some(canPause)} onPress={async() => runAllAction(pauseAllDownloads)}>
            <Text size={12} color={theme['c-primary']}>{t('download_pause_all')}</Text>
          </Button>
          <Button style={styles.action} disabled={loading || allBusy || !tasks.some(task => task.status == 'paused')} onPress={async() => runAllAction(resumeAllDownloads)}>
            <Text size={12} color={theme['c-primary']}>{t('download_resume_all')}</Text>
          </Button>
        </View>
      </View>
      <FlatList
        data={tasks}
        keyExtractor={task => task.id}
        renderItem={({ item }) => <TaskItem task={item} disabled={allBusy} />}
        contentContainerStyle={styles.list}
        ListHeaderComponent={<View style={styles.listHeader}>
          <DirectorySelector />
          <Text size={11} color={theme['c-font-label']} style={styles.restartTip}>{t('download_restart_tip')}</Text>
          {loadError ? <Button style={styles.loadError} onPress={load}>
            <Text size={12}>{loadError}</Text>
            <Text size={12} color={theme['c-primary']}>{t('download_retry')}</Text>
          </Button> : null}
        </View>}
        ListEmptyComponent={<Text size={13} color={theme['c-font-label']} style={styles.empty}>{t(loading ? 'list_loading' : 'download_empty')}</Text>}
      />
    </View>
  )
}

const styles = createStyle({
  container: {
    flex: 1,
  },
  toolbar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderBottomWidth: 0.5,
  },
  title: {
    flexGrow: 1,
    marginVertical: 6,
  },
  toolbarActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  list: {
    paddingBottom: 12,
  },
  listHeader: {
    paddingHorizontal: 12,
    paddingBottom: 10,
  },
  restartTip: {
    marginTop: 3,
  },
  loadError: {
    paddingVertical: 10,
    gap: 5,
  },
  task: {
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 4,
    borderBottomWidth: 0.5,
  },
  subtitle: {
    marginTop: 4,
  },
  progressText: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 5,
    marginTop: 8,
    marginBottom: 5,
  },
  progressTrack: {
    height: 3,
    overflow: 'hidden',
    borderRadius: 2,
  },
  progressFill: {
    height: '100%',
  },
  detail: {
    marginTop: 6,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    marginTop: 2,
  },
  action: {
    paddingHorizontal: 9,
    paddingVertical: 9,
    borderRadius: 4,
  },
  empty: {
    paddingHorizontal: 24,
    paddingVertical: 30,
    textAlign: 'center',
  },
})
