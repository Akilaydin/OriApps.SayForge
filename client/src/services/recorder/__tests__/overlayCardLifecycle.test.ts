import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  presentOverlay: vi.fn((_data: unknown) => Promise.resolve(1)),
  updateOverlay: vi.fn((_data: unknown) => Promise.resolve()),
  hideOverlay: vi.fn(() => Promise.resolve()),
  setEscapeActionMode: vi.fn((_mode: string, _token?: number) => Promise.resolve()),
  setCardHotkeys: vi.fn((_actions: string[], _token?: number) => Promise.resolve()),
}))

vi.mock('../../bridge', () => ({
  presentOverlay: mocks.presentOverlay,
  updateOverlay: mocks.updateOverlay,
  hideOverlay: mocks.hideOverlay,
  setEscapeActionMode: mocks.setEscapeActionMode,
  setCardHotkeys: mocks.setCardHotkeys,
  copyText: vi.fn(() => Promise.resolve()),
}))
vi.mock('../../debugLog', () => ({ addRuntimeEvent: vi.fn() }))
vi.mock('../../store', () => ({
  getSetting: vi.fn((_key: string, fallback: unknown) => Promise.resolve(fallback)),
}))
vi.mock('@/i18n', () => ({
  getLocale: () => 'en',
  t: (key: string) => key,
}))

import { OverlayService } from '../OverlayService'

const KEEPALIVE_MS = 8000
const NATIVE_TTL_MS = 20000

function newService() {
  return new OverlayService(() => 0)
}

function hotkeyCalls(): Array<[string[], number]> {
  return mocks.setCardHotkeys.mock.calls.map(([actions, token]) => [actions ?? [], token ?? 0])
}

function escapeModes(): string[] {
  return mocks.setEscapeActionMode.mock.calls.map(([mode]) => String(mode))
}

function lastPayload(fn: { mock: { calls: unknown[][] } }): Record<string, unknown> | undefined {
  const calls = fn.mock.calls
  if (calls.length === 0) return undefined
  return calls[calls.length - 1][0] as Record<string, unknown>
}

describe('overlay card lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.presentOverlay.mockClear()
    mocks.updateOverlay.mockClear()
    mocks.hideOverlay.mockClear()
    mocks.setEscapeActionMode.mockClear()
    mocks.setCardHotkeys.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('result cards never expire automatically', () => {
    const service = newService()
    service.showFallback('What is the weather today?', 'not_editable', 7)

    vi.advanceTimersByTime(30 * 60 * 1000)
    expect(mocks.hideOverlay).not.toHaveBeenCalled()
  })

  it('failure cards expire after five seconds', () => {
    const service = newService()
    service.showFailure({ title: 'recorder.emptyAfterProcessingTitle', recovery: 'none', token: 8 })

    vi.advanceTimersByTime(4_000)
    expect(mocks.hideOverlay).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2_000)
    expect(mocks.hideOverlay).toHaveBeenCalled()
  })

  it('empty recognition uses a toast without key takeover', () => {
    for (const reason of ['silent', 'no_text'] as const) {
      mocks.presentOverlay.mockClear()
      mocks.setEscapeActionMode.mockClear()
      const service = newService()

      service.showNoSpeech(reason, { runId: 1 })

      const states = mocks.presentOverlay.mock.calls
        .map((call) => (call[0] as { state?: string } | undefined)?.state)
      expect(states).toEqual(['toast'])
      expect(states).not.toContain('failure')
      const modes = mocks.setEscapeActionMode.mock.calls.map((call) => call[0])
      expect(modes.every((mode) => mode === 'off')).toBe(true)
    }
  })

  it('renews visible cards before native TTL expires', () => {
    const service = newService()
    service.showFallback('What is the weather today?', 'not_editable', 7)

    const initialHotkeys = hotkeyCalls().length
    const initialEscapes = escapeModes().length
    expect(KEEPALIVE_MS).toBeLessThan(NATIVE_TTL_MS)

    vi.advanceTimersByTime(NATIVE_TTL_MS + KEEPALIVE_MS)

    const renewals = hotkeyCalls().length - initialHotkeys
    expect(renewals).toBeGreaterThanOrEqual(Math.floor(NATIVE_TTL_MS / KEEPALIVE_MS))
    expect(escapeModes().length).toBeGreaterThan(initialEscapes)
    for (const [actions, token] of hotkeyCalls()) {
      expect(actions).toEqual(['copy'])
      expect(token).toBe(7)
    }
  })

  it('renews processing Escape across the native two-minute deadline and releases it on insertion', async () => {
    const service = newService()
    service.showThinking(300, 42)
    vi.advanceTimersByTime(20 * 60 * 1000)
    expect(mocks.setEscapeActionMode.mock.calls.length).toBeGreaterThan(120)
    expect(mocks.setEscapeActionMode.mock.calls.every(([mode, token]) =>
      mode === 'cancel_processing' && token === 42)).toBe(true)
    await service.disableEscapeAction()
    expect(mocks.setEscapeActionMode).toHaveBeenLastCalledWith('off', 0)
    mocks.setEscapeActionMode.mockClear()
    vi.advanceTimersByTime(KEEPALIVE_MS * 3)
    expect(mocks.setEscapeActionMode).not.toHaveBeenCalled()
  })

  it('never refreshes a previous processing token after cancellation or a new run', () => {
    const service = newService()
    service.showThinking(10, 1)
    service.showCanceled()
    service.showWaiting()
    service.showThinking(10, 2)
    mocks.setEscapeActionMode.mockClear()
    vi.advanceTimersByTime(KEEPALIVE_MS * 3)
    expect(mocks.setEscapeActionMode.mock.calls).toEqual([
      ['cancel_processing', 2], ['cancel_processing', 2], ['cancel_processing', 2],
    ])
    service.hide()
    mocks.setEscapeActionMode.mockClear()
    vi.advanceTimersByTime(KEEPALIVE_MS * 3)
    expect(mocks.setEscapeActionMode).not.toHaveBeenCalled()
  })

  it('result cards register Ctrl+C and Esc while failures only use Esc', () => {
    const service = newService()
    service.showFallback('What is the weather today?', 'not_editable', 7)
    expect(hotkeyCalls()[0]).toEqual([['copy'], 7])
    expect(escapeModes()).toContain('dismiss_fallback')

    mocks.setCardHotkeys.mockClear()
    mocks.setEscapeActionMode.mockClear()
    service.showFailure({ title: 'recorder.recognitionFailedTitle', recovery: 'unknown', token: 8 })
    expect(hotkeyCalls().every(([actions]) => actions.length === 0)).toBe(true)
    expect(escapeModes()).toContain('dismiss_fallback')
  })

  it('empty result cards do not register Ctrl+C', () => {
    const service = newService()
    service.showFallback('', 'not_editable', 7)
    expect(hotkeyCalls().every(([actions]) => actions.length === 0)).toBe(true)
  })

  it('preview token zero never takes over shortcuts', () => {
    const service = newService()
    service.showFallback('Preview text', 'not_editable', 0)

    expect(hotkeyCalls().every(([actions]) => actions.length === 0)).toBe(true)
    expect(escapeModes().every((mode) => mode === 'off')).toBe(true)

    mocks.setCardHotkeys.mockClear()
    vi.advanceTimersByTime(NATIVE_TTL_MS * 2)
    expect(mocks.setCardHotkeys).not.toHaveBeenCalled()
  })

  it('new cards release previous shortcuts', () => {
    const service = newService()
    service.showFallback('What is the weather today?', 'not_editable', 7)

    mocks.setCardHotkeys.mockClear()
    mocks.setEscapeActionMode.mockClear()
    service.showWaiting()

    expect(hotkeyCalls()).toContainEqual([[], 0])

    mocks.setEscapeActionMode.mockClear()
    service.startListeningTicker(9)
    mocks.setEscapeActionMode.mockClear()
    vi.advanceTimersByTime(KEEPALIVE_MS * 3)
    expect(escapeModes()).not.toContain('dismiss_fallback')

    service.stopListeningTicker()
  })

  it('hide releases shortcuts', () => {
    const service = newService()
    service.showFallback('What is the weather today?', 'not_editable', 7)

    mocks.setCardHotkeys.mockClear()
    service.hide()

    expect(hotkeyCalls()).toContainEqual([[], 0])
    expect(escapeModes()).toContain('off')
  })

  it('collapsed cards stop renewing', () => {
    const service = newService()
    service.showFallback('What is the weather today?', 'not_editable', 7)

    service.noteCardDismissed(7)
    mocks.setCardHotkeys.mockClear()
    mocks.setEscapeActionMode.mockClear()

    vi.advanceTimersByTime(KEEPALIVE_MS * 5)
    expect(hotkeyCalls().every(([actions]) => actions.length === 0)).toBe(true)
    expect(escapeModes().every((mode) => mode === 'off')).toBe(true)
  })

  it('accepts close reports only for the current card', () => {
    const service = newService()
    service.showFallback('First paragraph', 'not_editable', 7)
    service.showFallback('Second paragraph', 'not_editable', 9)

    mocks.setCardHotkeys.mockClear()
    service.noteCardDismissed(7)

    expect(mocks.setCardHotkeys).not.toHaveBeenCalled()
    vi.advanceTimersByTime(KEEPALIVE_MS + 100)
    expect(hotkeyCalls()).toContainEqual([['copy'], 9])
  })

  it('late recovery updates require the current token', () => {
    const service = newService()
    service.showFailure({ title: 'recorder.protocolIncompleteTitle', recovery: 'unknown', token: 8 })
    expect(lastPayload(mocks.presentOverlay)).toMatchObject({
      state: 'failure',
      failureRecovery: 'unknown',
    })

    service.updateFailureRecovery('history', 8)
    expect(lastPayload(mocks.updateOverlay)).toMatchObject({
      state: 'failure',
      failureRecovery: 'history',
    })

    mocks.updateOverlay.mockClear()
    service.updateFailureRecovery('history', 7)
    expect(mocks.updateOverlay).not.toHaveBeenCalled()
  })

  it('recovery updates retain title and reason', () => {
    const service = newService()
    service.showFailure({
      title: 'recorder.recognitionFailedTitle',
      detail: 'err.provider.insufficientBalance',
      recovery: 'unknown',
      token: 8,
    })
    service.updateFailureRecovery('history', 8)

    expect(lastPayload(mocks.updateOverlay)).toMatchObject({
      state: 'failure',
      failureTitle: 'recorder.recognitionFailedTitle',
      failureDetail: 'err.provider.insufficientBalance',
      failureRecovery: 'history',
    })
  })

  it('new cards do not inherit a collapsed card title', () => {
    const service = newService()
    service.showFailure({ title: 'recorder.recognitionFailedTitle', detail: 'Insufficient balance', recovery: 'none', token: 8 })
    service.hide()

    mocks.presentOverlay.mockClear()
    service.showFailure({ title: 'recorder.processingTimeoutTitle', recovery: 'none', token: 9 })
    expect(lastPayload(mocks.presentOverlay)).toMatchObject({
      failureTitle: 'recorder.processingTimeoutTitle',
      failureDetail: '',
    })
  })

  it('grace-period waiting uses independent Esc semantics', () => {
    const service = newService()
    service.showAwaitingLateResult(15, 11)

    expect(lastPayload(mocks.presentOverlay)).toMatchObject({
      state: 'thinking',
      thinkingNote: 'late',
    })
    expect(escapeModes()).toContain('abandon_late_result')
    expect(hotkeyCalls().every(([actions]) => actions.length === 0)).toBe(true)
  })
})
