import { BufferedProvider } from './BufferedProvider'
import { loadLocalSelection, localModelLabel, preloadLocalModel, transcribeLocally, type LocalSelection } from './localAsr'
import { restoreHotwordSpacing } from '../textPostProcess'
import type { TranscriptionCallbacks, WorkMode } from './types'

export class LocalAPIProvider extends BufferedProvider {
  readonly mode: WorkMode = 'local_asr'
  private selection?: LocalSelection
  private loading?: Promise<void>
  private generation = 0
  loadError = ''

  async connect(callbacks: TranscriptionCallbacks): Promise<void> {
    this.callbacks = callbacks
    if (this.ready) {
      callbacks.onStateChange?.('connected')
      callbacks.onReady?.({ asr: true })
      return
    }

    if (!this.loading) {
      const generation = this.generation
      this.loadError = ''
      callbacks.onStateChange?.('connecting')
      this.loading = (async () => {
        try {
          const selection = await loadLocalSelection()
          if (generation !== this.generation) return
          await preloadLocalModel(selection)
          if (generation !== this.generation) return
          this.selection = selection
          this.ready = true
          this.callbacks.onStateChange?.('connected')
          this.callbacks.onReady?.({ asr: true })
        } catch (error) {
          if (generation !== this.generation) return
          this.ready = false
          this.loadError = String(error)
          this.callbacks.onStateChange?.('error')
          throw error
        }
      })()
    }
    const pending = this.loading
    try { await pending }
    finally { if (this.loading === pending) this.loading = undefined }
  }

  disconnect(): void {
    this.generation++
    this.selection = undefined
    this.loading = undefined
    super.disconnect()
  }

  protected async processAudio(audioB64: string, durationSec: number, runId: number): Promise<void> {
    const selection = this.selection
    const start = this.startOpts
    if (!selection || !start || !this.isRunCurrent(runId)) return
    const result = await transcribeLocally(selection, audioB64)
    // An in-flight native call may finish after Esc. Never publish its result.
    if (!this.isRunCurrent(runId)) return
    const asrText = restoreHotwordSpacing(result.text, start.hotwords ?? [])
    const asrMs = result.elapsed_ms
    this.callbacks.onASR?.({ text: asrText, asrMs, durationSec })
    if (!this.isRunCurrent(runId)) return
    this.callbacks.onFinal?.({
      asrText, asrMs, durationSec,
      asrEngine: 'transcribe.cpp', asrModel: localModelLabel(selection),
    })
    if (this.isRunCurrent(runId)) this.callbacks.onDone?.()
  }
}
