import { useState } from 'react'
import CloudAPISection from './CloudAPISection'
import LocalASRSection from './LocalASRSection'
import { Button } from '@/components/ui/button'
import { Feedback } from '@/components/ui/feedback'
import { changeVoiceEngine } from '@/services/recorder'
import { setSetting } from '@/services/store'
import { getWorkMode, switchProvider } from '@/services/transcription'
import { refreshModeStatus } from '@/stores/modeStatus'
import AsrTestSection from './AsrTestSection'
import { useT } from '@/i18n/useT'

export default function VoiceEnginePage() {
  const t = useT()
  const [mode, setMode] = useState(getWorkMode)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function useCloud() {
    setBusy(true)
    setError('')
    try {
      await changeVoiceEngine(async () => {
        await setSetting('workMode', 'cloud_api')
        await switchProvider('cloud_api')
      })
      setMode('cloud_api')
      await refreshModeStatus()
    } catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }
  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="mb-2 text-2xl font-bold">{t('nav.voiceEngine')}</h1>
      <p className="mb-6 text-sm text-muted-foreground">{t('voiceEngine.subtitle')}</p>
      <div className="space-y-6">
        <LocalASRSection onModeChange={setMode} />
        <div id="engine-config">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">{t('mode.cloudApi')}</h2>
            <Button size="sm" variant="outline" disabled={busy || mode === 'cloud_api'} onClick={() => void useCloud()}>{mode === 'cloud_api' ? t('localAsr.active') : t('localAsr.useCloud')}</Button>
          </div>
          {error && <Feedback tone="error" message={error} />}
          {mode === 'cloud_api' && <CloudAPISection />}
        </div>
        {mode === 'cloud_api' && <AsrTestSection workMode="cloud_api" />}
      </div>
    </div>
  )
}
