import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { ScrollView, View } from 'react-native'
import Button from '@/components/common/Button'
import CheckBox from '@/components/common/CheckBox'
import Dialog, { type DialogType } from '@/components/common/Dialog'
import Text from '@/components/common/Text'
import { addDownloads, getAvailableDownloadQualities } from '@/core/download'
import { useI18n } from '@/lang'
import settingState from '@/store/setting/state'
import { useTheme } from '@/store/theme/hook'
import { createStyle, toast } from '@/utils/tools'
import DirectorySelector from './DirectorySelector'
import { getDownloadDirectoryPreference } from './directory'

export interface DownloadModalProps {
  onDownloaded?: () => void
}
export interface DownloadModalType {
  show: (musicInfos: LX.Music.MusicInfo[]) => void
}

const qualityOrder: LX.Quality[] = ['128k', '192k', '320k', 'flac', 'ape', 'wav', 'flac24bit']
const getQualityOptions = (musicInfos: LX.Music.MusicInfoOnline[]) => {
  const available = musicInfos.map(getAvailableDownloadQualities)
  const common = qualityOrder.filter(quality => available.length && available.every(qualities => qualities.includes(quality)))
  return common.length ? common : qualityOrder.filter(quality => available.some(qualities => qualities.includes(quality)))
}

export default forwardRef<DownloadModalType, DownloadModalProps>(({ onDownloaded }, ref) => {
  const t = useI18n()
  const theme = useTheme()
  const dialogRef = useRef<DialogType>(null)
  const submittingRef = useRef(false)
  const [visible, setVisible] = useState(false)
  const [musicInfos, setMusicInfos] = useState<LX.Music.MusicInfoOnline[]>([])
  const [qualities, setQualities] = useState<LX.Quality[]>([])
  const [quality, setQuality] = useState<LX.Quality>('128k')
  const [submitting, setSubmitting] = useState(false)
  const [directoryBusy, setDirectoryBusy] = useState(true)

  useImperativeHandle(ref, () => ({
    show(infos) {
      if (submittingRef.current) return
      const online = infos.filter((info): info is LX.Music.MusicInfoOnline => info.source != 'local')
      const qualities = getQualityOptions(online)
      const preferred = settingState.setting['player.playQuality']
      setMusicInfos(online)
      setQualities(qualities)
      setQuality(qualities.includes(preferred) ? preferred : qualities[0] ?? '128k')
      setDirectoryBusy(true)
      setVisible(true)
      requestAnimationFrame(() => { dialogRef.current?.setVisible(true) })
    },
  }))

  useEffect(() => {
    const updateQualities = () => {
      const qualities = getQualityOptions(musicInfos)
      setQualities(qualities)
      setQuality(quality => qualities.includes(quality) ? quality : qualities[0] ?? '128k')
    }
    global.state_event.on('apiSourceUpdated', updateQualities)
    return () => { global.state_event.off('apiSourceUpdated', updateQualities) }
  }, [musicInfos])

  const handleDownload = async() => {
    if (submittingRef.current || directoryBusy) return
    const available = getQualityOptions(musicInfos)
    if (!available.includes(quality)) {
      setQualities(available)
      setQuality(available[0] ?? '128k')
      toast(t('download_quality_unavailable'), 'long')
      return
    }
    submittingRef.current = true
    setSubmitting(true)
    try {
      const directory = await getDownloadDirectoryPreference()
      const result = await addDownloads(musicInfos, quality, directory)
      toast(t('download_added', result), 'long')
      dialogRef.current?.setVisible(false)
      onDownloaded?.()
    } catch (error: unknown) {
      toast(t('download_action_failed', { msg: error instanceof Error ? error.message : String(error) }), 'long')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <Dialog ref={dialogRef} title={t('download_select_quality')} onHide={() => { setVisible(false) }} keyHide={!submitting} bgHide={!submitting} closeBtn={!submitting}>
      {visible ? <>
        <ScrollView style={styles.content} keyboardShouldPersistTaps="handled">
          <Text size={13} numberOfLines={2} style={styles.description}>
            {musicInfos.length > 1 ? t('download_selected_songs', { num: musicInfos.length }) : `${musicInfos[0]?.name ?? ''} - ${musicInfos[0]?.singer ?? ''}`}
          </Text>
          {qualities.length ? <View style={styles.qualities}>
            {qualities.map(item => <CheckBox
              key={item}
              check={quality == item}
              label={t(`download_quality_${item}`)}
              disabled={submitting}
              need
              size={0.9}
              marginBottom={6}
              onChange={() => { setQuality(item) }}
            />)}
          </View> : <Text size={13} style={styles.description}>{t('download_quality_unavailable')}</Text>}
          {musicInfos.length > 1 ? <Text size={11} color={theme['c-font-label']}>{t('download_batch_tip')}</Text> : null}
          <DirectorySelector disabled={submitting} onBusyChange={setDirectoryBusy} />
          <Text size={11} color={theme['c-font-label']}>{t('download_restart_tip')}</Text>
        </ScrollView>
        <View style={styles.footer}>
          <Button style={styles.button} disabled={submitting} onPress={() => { dialogRef.current?.setVisible(false) }}>
            <Text size={14}>{t('cancel')}</Text>
          </Button>
          <Button style={{ ...styles.button, backgroundColor: theme['c-button-background'] }} disabled={submitting || directoryBusy || !qualities.length} onPress={handleDownload}>
            <Text size={14} color={theme['c-button-font']}>{t(submitting ? 'download_adding' : 'download_start')}</Text>
          </Button>
        </View>
      </> : null}
    </Dialog>
  )
})

const styles = createStyle({
  content: {
    flexGrow: 0,
    flexShrink: 1,
    width: 340,
    maxWidth: '100%',
    paddingHorizontal: 14,
    paddingTop: 12,
  },
  description: {
    marginBottom: 10,
  },
  qualities: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginBottom: 2,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    padding: 12,
    gap: 8,
  },
  button: {
    borderRadius: 4,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
})
