import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), setting: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }))
vi.mock('@/services/store', () => ({ getSetting: mocks.setting }))
vi.mock('@/services/debugLog', () => ({ addRuntimeEvent: vi.fn() }))
import { LocalAPIProvider } from '../LocalAPIProvider'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
function record(provider: LocalAPIProvider, runId: number) {
  expect(provider.start({ runId })).toBe(true)
  provider.sendAudio(new ArrayBuffer(16000))
  expect(provider.stop()).toBe(true)
}
beforeEach(() => {
  mocks.invoke.mockReset()
  mocks.setting.mockReset().mockResolvedValue(null)
})

describe('offline native ASR', () => {
  it('preloads once, becomes ready only after loading, and reuses the selected model', async () => {
    const load = deferred<void>()
    mocks.invoke.mockReturnValueOnce(load.promise).mockResolvedValue({text: 'Synthetic transcript', elapsed_ms: 20})
    const provider = new LocalAPIProvider(), onFinal = vi.fn(), onDone = vi.fn()
    const first = provider.connect({onFinal, onDone}), second = provider.connect({onFinal, onDone})
    await settle()
    expect(provider.isReady()).toBe(false)
    expect(provider.start({runId: 1})).toBe(false)
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith('local_asr_preload', {selection: {id: 'gigaam-v4'}})
    load.resolve(); await Promise.all([first,second])
    expect(provider.isReady()).toBe(true)
    record(provider, 1); await settle()
    record(provider, 2); await settle()
    expect(mocks.invoke.mock.calls.map(c=>c[0])).toEqual(['local_asr_preload','local_asr_transcribe','local_asr_transcribe'])
    expect(mocks.invoke.mock.calls[1][1]).toMatchObject({selection: {id: 'gigaam-v4'}, audioB64: expect.any(String)})
    expect(onFinal).toHaveBeenCalledTimes(2)
    expect(onFinal).toHaveBeenCalledWith({asrText:'Synthetic transcript',asrMs:20,durationSec:0.5,asrEngine:'transcribe.cpp',asrModel:'GigaAM-v4 RNN-T Q8_0'})
    expect(onDone).toHaveBeenCalledTimes(2)
  })
  it('keeps failures offline and supports explicit retry', async () => {
    mocks.invoke.mockRejectedValueOnce('Model missing').mockResolvedValueOnce(undefined)
    const provider = new LocalAPIProvider()
    await expect(provider.connect({})).rejects.toBe('Model missing')
    expect(provider.isReady()).toBe(false)
    expect(provider.loadError).toBe('Model missing')
    await provider.connect({})
    expect(provider.isReady()).toBe(true)
    expect(mocks.invoke.mock.calls.map(c=>c[0])).toEqual(['local_asr_preload','local_asr_preload'])
  })
  it('ignores a preload that completes after disconnect', async () => {
    const load = deferred<void>()
    mocks.invoke.mockReturnValue(load.promise)
    const provider = new LocalAPIProvider(), onReady = vi.fn()
    const pending = provider.connect({onReady}); await settle()
    provider.disconnect(); load.resolve(); await pending
    expect(provider.isReady()).toBe(false)
    expect(onReady).not.toHaveBeenCalled()
  })
  it.each(['resolve','reject'] as const)('isolates cancelled results: %s', async completion => {
    const first = deferred<{text:string;elapsed_ms:number}>()
    const second = deferred<{text:string;elapsed_ms:number}>()
    mocks.invoke.mockResolvedValueOnce(undefined).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const provider = new LocalAPIProvider(), onFinal = vi.fn(), onError = vi.fn(), onDone = vi.fn()
    await provider.connect({onFinal,onError,onDone})
    record(provider,1); provider.cancel(); record(provider,2)
    if (completion === 'resolve') first.resolve({text:'Stale',elapsed_ms:20})
    else first.reject(new Error('Stale failure'))
    await settle()
    expect(onFinal).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
    second.resolve({text:'Current',elapsed_ms:20}); await settle()
    expect(onFinal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({asrText:'Current'}))
    expect(onDone).toHaveBeenCalledOnce()
  })
})
