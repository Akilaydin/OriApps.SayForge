# Architecture

Technical reference for the current SayForge implementation. Product behavior belongs in `PRODUCT.md`.

## System

- One Windows desktop application: **Tauri 2 + Rust + React + TypeScript + Vite**.
- React manages the UI, microphone capture, recording lifecycle and text processing.
- Rust handles Win32 integration, persistence, offline recognition and cloud HTTP calls.
- Speech modes: `cloud_api` and `local_asr`. Retired `local`/server values normalize and persist as `cloud_api` at frontend startup.
- ASR produces the initial transcript; optional AI correction is a second, sequential OpenAI-compatible
  chat completion request. There is no context-aware writing stage or editor-text capture.
- Diagnostics previews and ZIP exports still redact historical Rust and frontend AI-provider log entries. Active ASR diagnostics exclude private response bodies, endpoint/model details and prompt content.
- SQLite persists settings and history. The app uses `com.oriapps.sayforge` as its identity.
- The Tauri 2 updater checks one public static GitHub Releases `latest.json` at startup or when requested in About. The signed NSIS is downloaded only after consent; a small UI prompt does not open a separate window and does not interrupt tray startup. On Windows the native updater launches the installer and exits the app.
- A push to `release` prepares a version commit containing only the five version
  manifest/lock files. It chooses the next patch above reserved stable tags/releases
  unless a higher version is explicitly prepared. Retries reuse the version commit
  identified by its original merge SHA while that commit remains the release tip; stale reruns fail before build/publication. Bot pushes do not recursively start workflows.
  Windows tests and one Tauri NSIS build run against that immutable prepared SHA. A separate
  job verifies transferred assets, updater signature metadata and checksums, then publishes a public release for that exact
  commit; existing version tags cannot be overwritten. See `docs/releasing.md`.
- NSIS uses the built-in `installMode: both` selection for current-user or
  per-machine installation; no custom installer template is maintained. The
  selection requires administrator access. Runtime storage remains per user.

## Dictation flow

```text
Global hotkey / UI
    -> Rust keyboard and active-window context hooks
    -> RecorderOrchestrator
    -> microphone capture (16 kHz mono PCM)
       -> CloudAPIProvider -> Rust ASR adapter -> configured API
       OR LocalAPIProvider -> Rust native ASR adapter -> cached model/session
    -> optional AI correction (text-only chat/completions)
    -> local text transforms
    -> text history
    -> captured Windows text target
       -> native insertion, or copyable fallback card
```

## Component ownership

Paths below are relative to `client/`.

### React / TypeScript (`src/`)

- `services/recorder/RecorderOrchestrator.ts` — state, PTT/hands-free events, session IDs, cancellation, timeouts and final results.
- `services/audio.ts` — `getUserMedia`, per-stream Web Audio `GainNode` with
  configurable local digital gain (0–18 dB, 1 dB steps; default enabled +6 dB),
  AudioWorklet with fallback, resampling and PCM frames. `autoGainControl: false`
  prevents WebRTC from adjusting the shared Windows microphone input level.
  Both recording and microphone test use the same constraints and digital gain,
  including the persisted noise-suppression preference. Device enumeration probes
  also explicitly disable WebRTC AGC.
  Capture generations isolate delayed device/worklet initialization and stop operations;
  teardown detaches resources before awaiting AudioContext closure.
- `services/micGain.ts` normalizes persisted gain values and computes the dB-to-linear
  multiplier. `micGainEnabled` and `micGainDb` are stored in existing SQLite app settings
  (defaults true/+6 dB). The recorder snapshots both with other runtime settings and
  passes them to `startCapture`; in-flight dictation is not altered by UI changes.
  The microphone test can update only its own `GainNode` during a 5-second test.
- `services/transcription/` — provider interface, mode selection, buffered cloud delivery and run isolation.
- `services/aiCorrection.ts` and `aiCorrectionSettings.ts` — optional independent correction
  request, fallback and legacy-compatible settings. The orchestrator gates stale results by run ID.
- `services/textPostProcess.ts` and `textReplacement.ts` — configurable output transformations.
- `services/recorder/OverlayService.ts` and `PasteService.ts` — progress/recovery UI and native insertion requests.
- Low/no-signal warnings use PCM RMS before speech detection. Once enough speech is
  detected, subsequent quiet gaps do not raise volume warnings; OS-mute confirmation
  remains independent.
- `services/store.ts` and `services/bridge.ts` — access to Tauri commands and persisted state.
- `services/actionFeedback.ts` owns transient main-window notifications and synchronous
  guards for user-triggered operations. Success follows the awaited operation; native
  dialog confirmation precedes destructive work. `components/ActionFeedback.tsx`
  reuses Feedback for a bounded accessible toast stack and inline save status.
  `hooks/useAutosaveFeedback.ts` serializes formatting/replacement snapshots and
  reports only the latest save outcome. No notification state is persisted.
- `stores/language.ts` — fixed English UI locale without stored language preferences; `stores/providerDefaults.ts` — provider startup defaults independent of UI language.
- `services/debugLog.ts` — bounded runtime diagnostics mirrored to native logs; no experimental session/audio viewer or separate PTT laboratory hook.
  Native command failures retain the operation and categorical cause (stable code,
  HTTP status, timeout, DNS/TLS or local failure), without IPC arguments or raw
  exception bodies. The shared runtime sink sanitizes private fields before memory,
  console and file output. Logging rejection is absorbed without recursive reporting.
  Updater and startup errors use the same reporter and existing feedback components.

### Rust (`src-tauri/src/`)

- `main.rs` — Tauri setup, commands, single-instance behavior, tray and windows.
- `commands/audio_mute.rs` serializes output mute, restore and exit preparation
  under one native mutex. The RAM snapshot holds the original endpoint ID and
  mute flag until SetMute succeeds. Exit preparation rejects late mute requests;
  failed restoration retains the snapshot and allows retry. Tray Quit restores
  before requesting exit; Tauri ExitRequested also restores and can prevent exit.
  Frontend mute/restore requests form a serial queue, which blocks updater
  reservation while pending. Before the Windows updater's direct process exit,
  installation restores output again and aborts on failure. No state is persisted
  for forced termination or power-loss recovery.
- `keyboard/`, `context/`, `commands/paste.rs` — global input hooks, foreground-target probing and Win32 insertion.
- `inject/mod.rs` — known Qt/vendor process names remain an editability fallback only when the target's UIA control is not explicitly disabled, read-only or non-editable. Detection of 360/QQ/Baidu security processes is diagnostic only and never grants insertion permission.
- `providers/` — OpenAI-compatible HTTP ASR, offline ASR, optional chat correction and capability reporting.
- `LocalAPIProvider` reuses the buffered provider contract and preloads the selected model before marking itself ready. Run IDs discard results after cancellation. Switching engines reserves the idle recorder, preserving insertion and fallback cards.
- `local_asr.rs` loads the pinned transcribe.cpp 0.6.0 C ABI from bundled resources, validates the ABI, and serializes native operations on a blocking worker with one cached model/session. CPU is selected explicitly: Vulkan inference with this release terminated the process on the tested Radeon 780M. A cancelled dictation discards its result; the native operation may finish before the next queued operation.
- `local_models.rs` provides the small pinned catalog and verifies managed files on download and initial load. Downloads stream into a temporary file with bounded reads, cancellation checks, SHA-256 and atomic replacement after verification. Custom GGUF files are user-selected, not catalog-verified.
- ASR IPC uses provider, API key and protocol/model options; old vendor-specific app IDs, workspace credentials and catalog flags are not used.
- Optional per-profile `reasoningEffort` is normalized into ASR `extra`, then emitted by the Rust chat adapter as top-level `reasoning_effort` only when nonblank. Both chat payload shapes and profile tests share this request builder; the multipart adapter ignores it.
- `storage/` and `commands/storage.rs` — SQLite migrations, settings and history.
- `commands/backup.rs` — local exports/imports; no WebDAV client or background backup scheduler.

## Storage

- SQLite: `%LOCALAPPDATA%\com.oriapps.sayforge\sayforge.db`, using WAL and versioned migrations.
  Command reads distinguish missing settings from failed queries or invalid stored
  JSON; failures return stable storage codes and log only SQLite/conversion metadata.
  Legacy internal fallback accessors and the database schema remain compatible.
- `%LOCALAPPDATA%\com.oriapps.sayforge\logs\sayforge.log` retains native and frontend
  diagnostics across restarts. Rotation keeps three 5 MiB backups; individual
  payloads are bounded to 8 KiB and flattened to one line. File failures are nonfatal.
- Managed local model weights live under `%LOCALAPPDATA%\com.oriapps.sayforge\local-asr-models`, separate from installer resources.
- `app_settings` holds JSON settings; `history_records` stores transcription records. Legacy prompt presets, app rules, corrections and feedback retain their existing tables for compatibility.
- Recording PCM lives only in the selected provider buffer; no second archive buffer or audio retention cleanup runs. Older audio files remain on disk. Log cleanup still follows its retention setting.
- Settings JSON export/import excludes history and audio. Legacy selected settings and full ZIP imports remain compatible; preview tokens protect settings import confirmation. Retired settings and SQLite columns/tables remain intact. History favorites and statistics have no active UI; recording no longer updates statistics.
- Full JSON configuration imports validate unique prompt IDs; no locale-specific rewriting of legacy built-in prompts occurs. Generic full ZIP import and rollback continue to use the existing storage schema.
- History search and count filter only ASR/AI text inside saved JSON records,
  with Unicode case normalization and literal wildcard escaping. TXT export
  reads all matching records through the same history query.
  Multi-statement history and collection mutations are transactional.
- Retired provider records and flat runtime credentials remain available for recovery; subsequent imports keep additional snapshots rather than overwriting the first backup. These settings do not re-enable unsupported providers.

## Invariants

- Run IDs and cancellation must prevent late results from updating another recording or editor field.
- Probe and preserve the original edit target; provide fallback text when native insertion fails or is unconfirmed.
- Protected Win32 paste snapshots HGLOBAL clipboard formats under one OpenClipboard lock
  before replacing the contents. CF_BITMAP is captured through Windows' CF_DIBV5
  conversion, retaining the image without copying a GDI handle as HGLOBAL. Snapshot
  format IDs are deduplicated; Windows synthesizes CF_BITMAP on restore. Other GDI,
  owner-display, private or inaccessible formats
  cause a fallback without changing the clipboard. Restore is serialized with later
  paste operations, requires the committed clipboard sequence number and text, and
  retries with the original snapshot until restoration succeeds or the clipboard
  changes. Partial write failures remain owned by their updated clipboard
  sequence, permitting recovery without replacing a newer user copy.
  Record sequences after CloseClipboard, including failed rollback/restore attempts:
  Windows can synthesize formats when closing. Require the SayForge owner window
  and stable sequence samples so a copy racing with close cannot be adopted.
- Explicit Copy and unprotected paste use the same owned-window snapshot/rollback
  path under the paste mutex. Successful writes supersede any pending restoration;
  failed writes retain or recover the previous clipboard formats. The Tauri Copy
  command resolves the main-window HWND without changing its frontend arguments.
- Keyboard injection requires an existing enabled target, matching foreground
  window and confirmed keyboard focus immediately before Ctrl+V. Win32 input
  event counts and console message delivery are never treated as verified text.
  Native edit-length changes confirm WM_PASTE. Keyboard paste additionally observes
  UIA TextPattern range length before/after one Ctrl+V, without fetching editor text
  or values, and requires the same UIA element and native focus to remain active.
  Password/unavailable metadata, absent TextPattern, unchanged length and documents
  reaching the bounded one-million-unit query remain unconfirmed. Ambiguous delivery
  shows the fallback card without an automatic second paste.
- Capture only target metadata for insertion; do not read editor text or send selections to ASR or AI correction providers.
  Foreground WinEvent notifications only reassert overlay topmost state; target
  context is captured on demand. The recorder owns insertion-failure fallback cards;
  native insertion does not automatically copy a failed transcript.
- Keep buffered ASR UI capabilities, protocol selection and Rust provider dispatch consistent. Retired streaming settings remain stored but are inert.
- Cloud ASR sends recorded audio and the selected Transcription Prompt. Optional correction sends
  only the already recognized transcript and its independent AI prompt, never recorded audio or editor context.
  Retired model files/settings remain untouched.
- Multipart and chat share the bundled `asrTimeout.json` policy: 120 seconds plus
  one second per audio second and a WAV/base64 upload budget at 16 KiB/s (4 KiB
  payload overhead). Duration is bounded to five minutes and native requests to
  thirty minutes. At 16 kHz, five-minute PCM receives 1,202 seconds. The registry
  applies one Tokio deadline across encoding, compatibility retries and responses;
  individual HTTP requests use the same budget. Frontend waiting adds 30 seconds
  before its existing 15-second late-result grace period. Cancellation/run gates
  continue to suppress stale results; canceled HTTP work may continue until its
  native deadline, as before. No recording archive or automatic retry was added.
  The processing overlay renews the bounded native Escape lease while cancellation
  is enabled, stopping renewal on state transitions or before insertion.
- Preserve settings, SQLite schema migrations and the application data path.
- Main and overlay WebView2 windows must use consistent environment-level browser flags.

## Transcription Prompt

One editable field retains the historical `systemInstruction` profile/flat-setting key.
No destructive migration or new SQLite schema is needed. Nonempty historical `userPrompt`
values are preserved in parsed profiles and backups only; they do not participate in requests.
Historical `llmText`/`llmMs` fields remain compatible. New history puts the locally transformed
final transcript in `llmText` and measures optional correction time in `llmMs` (zero when disabled).
History's model label comes from the ASR configuration snapshot used for the recording.
Chat ASR and AI correction share response parsing: non-text parts and thinking blocks
are excluded, and explicitly incomplete/non-text completions are rejected. Correction
failures retain safe categorical diagnostics and fall back to the original ASR text.

The runtime sends this single prompt as `extra.instructions`. Standard chat puts it in
the same `user` content array as the audio; its default transcription system message is
used only when the user field is blank. Hotword hints remain independent. Legacy data-URL
chat keeps custom instructions in `system`, avoiding user text that could mask discarded
unsupported audio. Multipart uses the same prompt in its `prompt` form field, with the
existing punctuation hint for blank input. Model/endpoint support controls what it means;
the separate AI correction is optional, not an ASR protocol fallback. Existing multipart
unsupported-prompt retry remains a compatibility fallback and may omit the hint.

## Optional AI correction

The `aiEnabled` setting defaults to off. When enabled with a complete independent
`cloudAi.apiUrl`, `.apiKey` and `.model` configuration, the recorder sends
ASR text to Rust `cloud_polish` via one OpenAI-compatible `/chat/completions` request.
An empty `cloudAi.systemPrompt` uses the default correction instructions.
The command accepts `text`, `ai_config` and `system_prompt` and returns `text` and
`elapsed_ms`. The native HTTP timeout is bounded to 15 seconds; the frontend has a
16-second wait limit. Provider errors, timeouts and empty corrected text fall back to
unaltered ASR text before local formatting. Remote correction endpoints require HTTPS;
only loopback endpoints may use HTTP, and redirects are disabled to prevent transcript/key
disclosure on cross-scheme redirects. Loopback HTTP bypasses system and environment proxies
so plaintext credentials and transcripts cannot leave the machine via a proxy.
Explicitly truncated model responses (for example,
`finish_reason: length`) also trigger raw-ASR fallback. Run-ID and cancellation checks after each
await prevent late AI responses from updating history or inserting text. Native and
frontend logs must never include audio, transcripts, prompts, API keys, endpoint URLs
or untrusted provider response bodies. No existing database schema changes are required.

## ASR protocol selection

Explicit protocols bypass detection. Auto tries the cached protocol first, then each remaining
HTTP protocol once. Only structured route/audio-payload compatibility failures permit another
protocol; authentication, rate limit, network, timeout, 5xx, ambiguous 4xx and 415 stop immediately.
Successful endpoint/model choices are cached in-process and invalidated only by incompatibility.
No persistent cache was added: it would persist private endpoint metadata, require invalidation
across credential/provider changes, and add SQLite work to the path. Unknown gateway errors require
the user to choose a protocol explicitly. Diagnostic attempts include only protocol/count/status;
provider response bodies, model names and endpoint URLs are excluded from ASR failure/start logs.

## WebView content policy

Release CSP permits bundled resources and Tauri IPC, data/blob PCM AudioWorklet modules,
audio previews and diagnostic images. Inline styles are needed by React; Google Fonts
hosts remain allowed for the existing main-page font. Remote API requests run in Rust,
so the WebView has no general HTTP/HTTPS API permission. Objects, frames and forms are
blocked. Dev CSP additionally allows Vite's inline React refresh script and loopback HMR
on ports 1420/1421; custom `TAURI_DEV_HOST` needs an explicit matching dev CSP override.
Tauri's automatic bundled-script/style hashes and nonces remain enabled, as described in
[Tauri CSP guidance](https://v2.tauri.app/security/csp/).
WebView2 automatically allows microphone and denies camera; other permissions use the
browser default. Shared browser flags prevent background throttling while retaining
normal HTTPS certificate validation; unavailable Google Fonts use CSS fallbacks.

## Cloud audio encoding

Saved-active and explicit-draft ASR tests share `asrTest.ts` for RIFF chunk validation,
PCM Base64 and the native request. Draft tests use `asrConfigFromProfile` directly;
saved tests use the same transaction snapshot as recording. The bundled English fixture
and its playback remain. UI guards suppress duplicate tests and updates after unmount.

Each cloud recording starts one asynchronous settings snapshot without delaying audio
capture. `store_get_settings` reads requested settings in one SQLite read transaction.
The complete selected profile is authoritative; flat settings are a legacy fallback only.
Mid-recording profile/key edits affect the next recording. Pending config belongs to its
run, is released at stop/cancel, and cannot submit or deliver results for a stale run.
Settings errors omit private IPC detail; existing schema/settings keys remain unchanged.

Multipart and standard chat reuse the existing mono 64 kbps LAME encoder on a blocking
worker. Multipart sends `audio.mp3`/`audio/mpeg` or `audio.wav`/`audio/wav`.
Missing legacy codec settings and legacy chat remain WAV. New profile defaults alone
change to MP3; migrations preserve WAV. A 415 stops without another paid request.
Users can explicitly select WAV for incompatible endpoints. LAME/LGPL notices remain.

## PCM IPC

PCM IPC remains the existing JSON/Base64 contract. The encoder assembles bounded 8192-byte
strings instead of one character at a time, reducing temporary JS heap on long recordings.
An isolated Windows/WebView2 test confirms raw `InvokeBody::Raw` support in the installed
Tauri version. Adopting it would also require changing metadata and PCM adapter contracts;
that broader change is deferred. Recording buffer copies/run isolation remain unchanged.

## Windows autostart

Autostart initialization never enables an unregistered/disabled install. Migration
refreshes `--minimized` only when Windows reports an existing enabled entry; `enable()`
updates it without a preceding destructive `disable()`. Flags are written after success;
read/write failures leave migration pending. Both historical string and boolean migration
flags are accepted. Settings uses OS readback, showing failure/retry when state is unknown.

## Signed optional updates

`src/services/appUpdates.ts` coordinates a single startup/manual check through
`@tauri-apps/plugin-updater`, transient state and one install attempt. The main
window alone has `updater:default` capability; tray/overlay do not. Background
network errors are ignored, manual checks display their outcome. "Later" never
starts a download or permanently blacklists a version. No recurring HTTP polling
or extra updater process runs while the application is idle.

When the user accepts, the official updater downloads and verifies the signed
installer. Before installation, `RecorderOrchestrator.beginUpdateInstallation()`
atomically checks for in-flight capture, transcription, late results, insertion
and undismissed fallback cards, then reserves the idle state against a new
shortcut-triggered recording. If busy, the updater waits (and can be canceled).
Failed installation releases that reservation. The NSIS updater uses `passive`
mode, which may request administrator access with existing `installMode: both`.
User data remain under `%LOCALAPPDATA%\com.oriapps.sayforge`.

The release workflow signs the **existing single NSIS `.exe`** using an
encrypted Tauri updater signing key from GitHub Actions Secrets. It does not
perform Windows Authenticode signing. The build produces `.exe.sig`, and the
build and publish stages in the same trusted release job both cryptographically
verify the NSIS signature against `plugins.updater.pubkey`, using a small
independent Rust CLI that shares Tauri's `minisign-verify` algorithm. The verifier
and staged release files stay on the runner; the publish stage validates the
signature **before creating the tag**. It also validates six expected assets,
hashes and the `windows-x86_64`
entry in `latest.json`, publishing the manifest last. Neither existing tags nor
past release assets are modified. See `docs/releasing.md` for key backup and
upgrade verification; `v0.2.4` still requires a manual upgrade.

## Home and themes

Home and light/dark/Claude themes are retained: root remains the Settings-close destination
and shortcut refresher; themes share one variable renderer. Unknown/legacy theme IDs resolve
to light without rewriting their stored value; prototype-property names are rejected as
theme IDs. New default is explicitly light, matching the previous unknown-ID fallback.

## Legacy ZIP restore

Keep format-version-1 `kind: full` archives with `backup.json` and optional `audio/`
entries. Restore settings, presets, app rules, history, corrections and feedback; rewrite
historical audio paths to the current audio directory. Missing collections and unrelated
audio remain untouched; retired model entries are ignored. Settings-only JSON import
continues to preserve existing history/audio. No full-ZIP export is reintroduced.

Preflight rejects unsafe archive paths/symlinks, Windows special filenames, duplicate
manifests and colliding flattened audio names. Bound JSON to 64 MiB, audio files to
512 MiB, ZIP file and total extracted audio each to 8 GiB, and entry count to 100,000. Stream
audio into unique staging directories and validate sizes/CRC before replacing files.
Reuse existing collection SQL in one transaction; keep displaced audio for rollback
on ordinary filesystem/SQLite errors. An incomplete rollback retains recovery files
and reports their directory. SQLite and filesystem changes are not jointly crash-safe;
there is no automatic recovery after forced process termination/power loss.

The existing `zip` 0.6.6 dependency remains required by diagnostics creation/reading.
Removal needs a separately agreed migration path for old archives.

## Development CI

PR checks also run on trusted main pushes to warm shared Rust test/release dependencies.
Complete and failed-run cache snapshots use separate keys; Cargo validates restored artifacts.
Both PR and release builds report cache/build metadata in job summaries; Cargo timing files stay on the runner. Manual profile experiments
check EXE startup and synthetic audio on disposable Windows runners. See [Development CI](docs/development-ci.md).

## Open questions

- Verified minimum Windows version.
- Windows Authenticode signing and verified installer upgrade paths for both NSIS scopes.
