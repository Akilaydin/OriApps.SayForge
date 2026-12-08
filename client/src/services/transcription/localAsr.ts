import { invoke } from '@tauri-apps/api/core'
import { getSetting } from '../store'

export type LocalModelId = 'gigaam-v4' | 'parakeet-ultra' | 'custom'
export interface LocalSelection {
  id: LocalModelId
  customPath?: string
}

export interface LocalModelInfo {
  id: Exclude<LocalModelId, 'custom'>
  name: string
  size: number
  downloaded: boolean
}

export interface LocalDownloadProgress {
  id: string
  bytes: number
  total: number
}

export const LOCAL_SELECTION_KEY = 'localAsr.selection'
export async function loadLocalSelection(): Promise<LocalSelection> {
  const value = await getSetting<unknown>(LOCAL_SELECTION_KEY, null)
  if (value && typeof value === 'object' && 'id' in value) {
    if (value.id === 'parakeet-ultra') return { id: value.id }
    if (value.id === 'custom' && 'customPath' in value && typeof value.customPath === 'string') {
      return { id: value.id, customPath: value.customPath }
    }
  }
  return { id: 'gigaam-v4' }
}

export function localModelLabel(selection: LocalSelection): string {
  if (selection.id === 'gigaam-v4') return 'GigaAM-v4 RNN-T Q8_0'
  if (selection.id === 'parakeet-ultra') return 'Parakeet Ultra Q8_0'
  return selection.customPath?.split(/[\\/]/).pop() || 'Custom GGUF'
}

export function preloadLocalModel(selection: LocalSelection): Promise<void> {
  return invoke('local_asr_preload', { selection })
}

export function transcribeLocally(selection: LocalSelection, audioB64: string) {
  return invoke<{ text: string; elapsed_ms: number }>('local_asr_transcribe', { selection, audioB64 })
}
