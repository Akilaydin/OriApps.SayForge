import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../debugLog', () => ({ addRuntimeEvent: vi.fn() }))
import { startCapture, stopCapture } from '../audio'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function stream(id: string) {
  const track = {
    label: id, enabled: true, muted: false, readyState: 'live',
    getSettings: () => ({ deviceId: id }), stop: vi.fn(),
  }
  return { track, getAudioTracks: () => [track], getTracks: () => [track] }
}

const contexts: FakeAudioContext[] = []
class FakeAudioContext {
  sampleRate = 16000
  state = 'running'
  destination = {}
  module = deferred<void>()
  audioWorklet = { addModule: vi.fn(() => this.module.promise) }
  close = vi.fn(async () => { this.state = 'closed' })
  resume = vi.fn(async () => { this.state = 'running' })
  createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }))
  createGain = vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }))
  createScriptProcessor = vi.fn(() => ({ onaudioprocess: null, connect: vi.fn(), disconnect: vi.fn() }))
  constructor() { contexts.push(this) }
}

class FakeWorklet extends EventTarget {
  port = { onmessage: null }
  disconnect = vi.fn()
}

const getUserMedia = vi.fn()
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve() }

describe('audio capture ownership', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    contexts.length = 0
    getUserMedia.mockReset()
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia, enumerateDevices: vi.fn(async () => []) } })
    vi.stubGlobal('window', { AudioContext: FakeAudioContext })
    vi.stubGlobal('AudioWorkletNode', FakeWorklet)
  })
  afterEach(async () => {
    await stopCapture()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('stops a microphone stream returned after the capture was canceled', async () => {
    const pending = deferred<ReturnType<typeof stream>>()
    getUserMedia.mockReturnValueOnce(pending.promise)
    const capture = startCapture('old', vi.fn())
    const failure = expect(capture).rejects.toMatchObject({ name: 'AbortError' })
    await flush()
    expect(getUserMedia).toHaveBeenCalledOnce()
    await stopCapture()
    const late = stream('old')
    pending.resolve(late)
    await failure
    expect(late.track.stop).toHaveBeenCalledOnce()
    expect(contexts).toHaveLength(0)
  })

  it('late worklet completion cannot destroy the next recording', async () => {
    const old = stream('old'), current = stream('current')
    getUserMedia.mockResolvedValueOnce(old).mockResolvedValueOnce(current)
    const first = startCapture('old', vi.fn())
    const failure = expect(first).rejects.toMatchObject({ name: 'AbortError' })
    await flush()
    const oldCtx = contexts[0]
    expect(oldCtx.audioWorklet.addModule).toHaveBeenCalledOnce()
    await stopCapture()
    expect(old.track.stop).toHaveBeenCalledOnce()
    expect(oldCtx.close).toHaveBeenCalledOnce()
    const second = startCapture('current', vi.fn())
    await flush()
    const newCtx = contexts[1]
    newCtx.module.resolve()
    await second
    oldCtx.module.resolve()
    await failure
    expect(newCtx.close).not.toHaveBeenCalled()
    expect(current.track.stop).not.toHaveBeenCalled()
    await stopCapture()
    await vi.advanceTimersByTimeAsync(2000)
    expect(newCtx.createScriptProcessor).not.toHaveBeenCalled()
    expect(oldCtx.createScriptProcessor).not.toHaveBeenCalled()
  })

  it('a slow AudioContext close cannot clear the replacement capture', async () => {
    const old = stream('old'), current = stream('current')
    getUserMedia.mockResolvedValueOnce(old).mockResolvedValueOnce(current)
    const first = startCapture('old', vi.fn())
    await flush()
    const oldCtx = contexts[0]
    oldCtx.module.resolve()
    await first
    const closing = deferred<void>()
    oldCtx.close.mockReturnValueOnce(closing.promise)
    const stopping = stopCapture()
    const second = startCapture('current', vi.fn())
    await flush()
    const newCtx = contexts[1]
    newCtx.module.resolve()
    await second
    closing.resolve()
    await stopping
    expect(newCtx.close).not.toHaveBeenCalled()
    expect(current.track.stop).not.toHaveBeenCalled()
    await stopCapture()
    expect(newCtx.close).toHaveBeenCalledOnce()
    expect(current.track.stop).toHaveBeenCalledOnce()
  })
})
