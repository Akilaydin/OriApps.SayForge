//
//

import { loadAsrProfiles } from '../features/settings/asrProfileStore'
import {
  describeAsrMissing,
  resolveActiveAsrProfile,
  resolveAsrRuntimeProvider,
} from '../features/settings/asrProviderCatalog'
import { subscribeLocale, t } from '@/i18n'
import { getWorkMode, getProvider, type WorkMode } from '@/services/transcription'
import { LocalAPIProvider } from '@/services/transcription/LocalAPIProvider'
import { loadLocalSelection, localModelLabel } from '@/services/transcription/localAsr'

export type ModeStatusMode = WorkMode

export interface ModeStatus {
  mode: ModeStatusMode
  detail: string
  ready: boolean | null
  blockedReason: string
}

type Listener = () => void

let currentStatus: ModeStatus = { mode: 'cloud_api', detail: '', ready: false, blockedReason: '' }
const listeners = new Set<Listener>()

function emitChange() {
  for (const listener of listeners) listener()
}

export function getModeStatus(): ModeStatus {
  return currentStatus
}

export function subscribeModeStatus(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function cloudProviderShort(provider: string): string {
  switch (provider) {
    case 'openai_compat': return 'OpenAI-compatible'
    default: return provider
  }
}

export async function refreshModeStatus(): Promise<void> {
  const mode = getWorkMode()

  let detail: string
  let ready: boolean
  let blockedReason: string

  if (mode === 'local_asr') {
    const selection = await loadLocalSelection()
    detail = localModelLabel(selection)
    const provider = getProvider()
    ready = provider.isReady()
    blockedReason = ready ? '' : (provider instanceof LocalAPIProvider && provider.loadError) || t('localAsr.notReady')
  } else {
    const state = await loadAsrProfiles()
    const active = resolveActiveAsrProfile(state.profiles, state.activeId)
    if (!active) {
      detail = t('modeStatus.notConfigured')
      ready = false
      blockedReason = t('modeStatus.noAsrService')
    } else {
      detail = cloudProviderShort(resolveAsrRuntimeProvider(active))
      const missing = describeAsrMissing(active)
      ready = missing === ''
      blockedReason = missing
    }
  }

  if (getWorkMode() !== mode) return
  if (
    currentStatus.mode === mode
    && currentStatus.detail === detail
    && currentStatus.ready === ready
    && currentStatus.blockedReason === blockedReason
  ) return
  currentStatus = { mode, detail, ready, blockedReason }
  emitChange()
}

subscribeLocale(() => { void refreshModeStatus() })
