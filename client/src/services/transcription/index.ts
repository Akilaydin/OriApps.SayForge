
import { getSetting, setSetting } from '../store'
import { addRuntimeEvent } from '../debugLog'
import { CloudAPIProvider } from './CloudAPIProvider'
import { LocalAPIProvider } from './LocalAPIProvider'
import type { TranscriptionProvider, WorkMode } from './types'

export type {
  TranscriptionProvider,
  TranscriptionCallbacks,
  StartOptions,
  StopOptions,
  FinalResult,
  ASRResult,
  WorkMode,
  ProviderState,
} from './types'

let currentProvider: TranscriptionProvider | null = null
let currentMode: WorkMode = 'cloud_api'

/** Treat the removed local/server modes and unknown legacy values as Cloud API. */
export function normalizeWorkMode(stored: unknown): WorkMode {
  return stored === 'local_asr' ? 'local_asr' : 'cloud_api'
}

function createProvider(mode: WorkMode): TranscriptionProvider {
  return mode === 'local_asr' ? new LocalAPIProvider() : new CloudAPIProvider()
}

export function getProvider(): TranscriptionProvider {
  if (!currentProvider) {
    currentProvider = createProvider(currentMode)
  }
  return currentProvider
}

export function getWorkMode(): WorkMode {
  return currentMode
}

export async function switchProvider(mode: WorkMode, force = false): Promise<TranscriptionProvider> {
  if (!force && mode === currentMode && currentProvider) {
    return currentProvider
  }

  addRuntimeEvent('info', 'transcription', 'Processing mode changed', { from: currentMode, to: mode })

  if (currentProvider) {
    try {
      currentProvider.disconnect()
    } catch {
      // ignore
    }
  }

  currentMode = mode
  currentProvider = createProvider(mode)
  return currentProvider
}

export async function initProviderFromStore(): Promise<void> {
  const stored = await getSetting('workMode', 'cloud_api')
  // Upgrade users of the removed Server Mode without connecting to a retired backend.
  // Persist the migration so other views observe the same effective mode.
  currentMode = normalizeWorkMode(stored)
  if (stored !== currentMode) {
    // Persist if possible, but do not block UI startup when storage is unavailable.
    await setSetting('workMode', currentMode).catch((error) => {
      addRuntimeEvent('warn', 'transcription', 'Could not persist legacy processing mode migration', {
        from: stored, to: currentMode, error: String(error),
      })
    })
  }
  currentProvider = createProvider(currentMode)
  addRuntimeEvent('info', 'transcription', 'Provider initialized', { mode: currentMode })
}
