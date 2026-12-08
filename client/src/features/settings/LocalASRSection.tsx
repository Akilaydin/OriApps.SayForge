import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Feedback } from '@/components/ui/feedback'
import { useT } from '@/i18n/useT'
import { changeVoiceEngine } from '@/services/recorder'
import { getWorkMode, switchProvider } from '@/services/transcription'
import { setSetting } from '@/services/store'
import { LOCAL_SELECTION_KEY, loadLocalSelection, localModelLabel, type LocalSelection, type LocalModelInfo, type LocalDownloadProgress } from '@/services/transcription/localAsr'
import { getModeStatus, refreshModeStatus, subscribeModeStatus } from '@/stores/modeStatus'
import { getEngineDraftDirty } from '@/stores/engineDraft'
import type { WorkMode } from '@/services/transcription'

function megabytes(bytes: number) {
  return (bytes / 1_000_000).toFixed(0) + ' MB'
}

export default function LocalASRSection({ onModeChange }: { onModeChange: (mode: WorkMode) => void }) {
  const t = useT()
  const status = useSyncExternalStore(subscribeModeStatus, getModeStatus)
  const [selection, setSelection] = useState<LocalSelection>({ id: 'gigaam-v4' })
  const [models, setModels] = useState<LocalModelInfo[]>([])
  const [customSize, setCustomSize] = useState<number | null>(null)
  const [progress, setProgress] = useState<LocalDownloadProgress | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const mounted = useRef(false)
  const active = status.mode === 'local_asr'

  async function refreshCatalog() {
    const rows = await invoke<LocalModelInfo[]>('local_model_catalog')
    if (mounted.current) setModels(rows)
  }

  useEffect(() => {
    mounted.current = true
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let hadProgress = false
    async function poll() {
      try {
        const next = await invoke<LocalDownloadProgress | null>('local_model_download_progress')
        if (stopped) return
        setProgress(next)
        if (hadProgress && !next) await refreshCatalog()
        hadProgress = next !== null
      } catch {
        if (!stopped) setError(t('localAsr.catalogFailed'))
      } finally {
        if (!stopped) timer = setTimeout(() => void poll(), 500)
      }
    }
    void refreshCatalog().catch(() => { if (!stopped) setError(t('localAsr.catalogFailed')) })
    void loadLocalSelection().then(async value => {
      if (stopped) return
      setSelection(value)
      if (value.id === 'custom' && value.customPath) {
        const size = await invoke<number>('local_custom_model_size', { path: value.customPath })
        if (!stopped) setCustomSize(size)
      }
    }).catch(() => { if (!stopped) setCustomSize(null) })
    void poll()
    return () => { stopped = true; mounted.current = false; clearTimeout(timer) }
  }, [])

  async function activate(next: LocalSelection) {
    if (getEngineDraftDirty()) throw new Error(t('asrTest.unsavedWarning'))
    await changeVoiceEngine(async () => {
      await setSetting(LOCAL_SELECTION_KEY, next)
      if (getWorkMode() !== 'local_asr') await setSetting('workMode', 'local_asr')
      await switchProvider('local_asr', true)
    })
    setSelection(next)
    onModeChange('local_asr')
    await refreshModeStatus()
  }

  async function useModel(next: LocalSelection) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await activate(next) }
    catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }

  async function browse() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const path = await open({ multiple: false, directory: false, filters: [{ name: 'GGUF', extensions: ['gguf'] }] })
      if (typeof path !== 'string') return
      const size = await invoke<number>('local_custom_model_size', { path })
      await activate({ id: 'custom', customPath: path })
      setCustomSize(size)
    } catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }

  async function download(id: string) {
    if (downloading || progress) return
    setDownloading(true)
    setError('')
    try { await invoke('local_model_download', { id }) }
    catch (e) {
      if (mounted.current && String(e) !== 'Download cancelled') setError(String(e))
    } finally {
      if (mounted.current) {
        setDownloading(false)
        setProgress(null)
        await refreshCatalog().catch(() => setError(t('localAsr.catalogFailed')))
      }
    }
  }

  async function cancelDownload() {
    if (!progress) return
    try { await invoke('local_model_cancel_download', { id: progress.id }) }
    catch (e) { setError(String(e)) }
  }

  const downloadBusy = downloading || progress !== null
  return (
    <Card>
      <CardContent className="space-y-4 p-6">
        <div>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">{t('localAsr.title')}</h2>
            {active && <span className="text-xs text-muted-foreground">{status.ready ? t('localAsr.ready') : t('localAsr.notReady')}</span>}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{t('localAsr.description')}</p>
        </div>
        {models.map(model => {
          const selected = active && selection.id === model.id
          const currentDownload = progress?.id === model.id ? progress : null
          return (
            <div className="rounded-md border p-3" key={model.id}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">{model.name}{model.id === 'gigaam-v4' && <span className="ml-2 text-xs text-muted-foreground">{t('localAsr.recommended')}</span>}</p>
                  <p className="text-xs text-muted-foreground">{megabytes(model.size)} · {model.downloaded ? t('localAsr.onDisk') : t('localAsr.notDownloaded')}</p>
                </div>
                <div className="flex gap-2">
                  {model.downloaded && <Button size="sm" variant="outline" disabled={busy || currentDownload !== null || (selected && status.ready === true)} onClick={() => void useModel({ id: model.id })}>
                    {selected ? status.ready ? t('localAsr.active') : t('common.retry') : t('localAsr.useModel')}
                  </Button>}
                  <Button size="sm" variant="outline" disabled={downloadBusy || busy || (selected && status.ready === true)} onClick={() => void download(model.id)}>
                    {model.downloaded ? t('localAsr.redownload') : t('localAsr.download')}
                  </Button>
                </div>
              </div>
              {currentDownload && <div className="mt-3 flex items-center gap-3">
                <progress className="h-2 flex-1" value={currentDownload.bytes} max={currentDownload.total} aria-label={t('localAsr.downloadProgress')} />
                <span className="text-xs">{Math.floor(currentDownload.bytes * 100 / currentDownload.total)}%</span>
                <Button size="sm" variant="outline" onClick={() => void cancelDownload()}>{t('common.cancel')}</Button>
              </div>}
            </div>
          )
        })}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">{t('localAsr.custom')}</p>
            <p className="break-all text-xs text-muted-foreground">{selection.id === 'custom' && customSize !== null ? localModelLabel(selection) + ' · ' + megabytes(customSize) : t('localAsr.customHint')}</p>
          </div>
          <div className="flex gap-2">
            {selection.id === 'custom' && customSize !== null && <Button size="sm" variant="outline" disabled={busy || (active && status.ready === true)} onClick={() => void useModel(selection)}>{active && status.ready ? t('localAsr.active') : t('localAsr.useModel')}</Button>}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void browse()}>{t('localAsr.browse')}</Button>
          </div>
        </div>
        {active && status.blockedReason && !status.ready && <Feedback tone="warning" message={status.blockedReason} />}
        {error && <Feedback tone="error" message={error} />}
      </CardContent>
    </Card>
  )
}
