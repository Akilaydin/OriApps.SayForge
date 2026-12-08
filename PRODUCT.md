# Product

`PRODUCT.md` defines SayForge's current user-facing behavior and scope. Implementation details belong in `ARCHITECTURE.md`.

## Overview

SayForge is an open-source Windows dictation app by OriApps. Press a global shortcut, speak, and insert recognized text into the active application. Users configure their own OpenAI-compatible speech endpoint.

## Current capabilities

Cloud ASR profile editors can test unsaved fields without changing the active saved
profile. The active-profile test uses saved settings and the bundled audio sample.

Cloud ASR settings are captured when recording starts. Changing the active profile,
API key, upload format or prompts during recording applies to the next recording.
The history model label describes the settings used for that recording.

Explicit saves, exports, imports, copies and deletions report their completed result.
Compact notifications use green for success and red for failure; cancellation is
neutral. Repeated notifications are grouped, can be dismissed with the keyboard,
and pause while hovered or focused. Frequent setting/dictionary changes use a
saving/saved indicator instead of a notification for each change. Destructive
deletion, reset, replacement import, draft clearing and tray Quit require confirmation.
Existing recording, ASR-test and updater progress/results remain inline.

Failures report the action that failed and a known cause with a recovery hint.
Startup initialization failures offer Retry instead of an empty window. Clipboard
failures distinguish unsafe formats, unavailable clipboard, lost focus and
unconfirmed delivery; unconfirmed delivery warns against duplicate insertion.
Background update failures remain silent. Technical causes are retained in the
existing rotating log files without recording audio, speech, credentials or
provider response bodies; there is no additional log interface.

- Configurable push-to-talk and hands-free shortcuts, microphone selection and a recording overlay.
- Optional system-output muting during recording restores the original device's
  mute state on stop, cancellation and normal Quit, including an output that was
  already muted. If restoration fails, Quit leaves SayForge running with a retry
  message. Forced process termination and power loss are not covered.
- Microphone boost is optional and adjustable in Settings → Microphone from 0–18 dB in
  1 dB steps. New installs and existing installs without these settings default to
  enabled at +6 dB (approximately ×2); disabling boost gives 0 dB while retaining
  the slider position. Settings persist locally and apply to the next dictation.
  Only SayForge's captured audio is amplified; the Windows microphone input level
  stays unchanged and WebRTC automatic gain control is disabled. The microphone
  test uses the same capture settings and can adjust gain during the test.
  High gain levels may increase noise or clip loud speech. Input warnings are
  limited to before speech is detected, so normal pauses do not prompt the user.
- Cloud speech recognition; cloud audio is uploaded after recording stops; live captions are not supported.
- One Transcription Prompt sent in the ASR request. Optional AI correction separately sends the
  recognized text to a configured OpenAI-compatible chat endpoint using its own prompt.
- Hotwords, local text replacements and formatting.
  Default text replacements cover common technical terms; an explicitly saved
  empty list disables replacements, and existing custom lists remain unchanged.
- Dictionary shows hotword delivery for the active HTTP protocol. Multipart uses its
  prompt for punctuation; chat sends hotwords as context without guaranteeing a match.
- Searchable local text history with copying and TXT export. Search matches
  transcript text (including historical refined text) only, ignores letter case, and treats `%` and `_`
  literally. The list, result count and export use the same filter.
- Local settings export/import and legacy ZIP restore, tray controls and diagnostics.
- Windows autostart is an explicit choice in Settings; new installs leave it off.
  Existing choices are preserved and enabled startup launches minimized in the tray.

## Dictation workflow

1. Select a microphone, speech engine and recording shortcut.
2. Record speech; the overlay shows the current state.
3. Stop recording. Speech is transcribed by the selected engine (the configured Transcription Prompt applies to cloud ASR). If enabled, a separate AI
   request corrects the transcript; otherwise the ASR text is used directly. Local text
   replacements and formatting are applied afterward.
4. Insert the result into the captured editable target. If insertion fails or cannot be confirmed, show a copyable fallback card.

Cancellation must not insert late results. Empty/silent recordings can produce no text. Not every Windows application permits automatic insertion.
Cloud processing waits within a bounded budget based on audio duration and a conservative
WAV/base64 upload at 128 Kibit/s, regardless of the selected codec or HTTP protocol.
For a five-minute recording this allows about twenty minutes for upload and response;
faster responses are used immediately and the user can cancel while waiting.
Chat ASR ignores provider reasoning content and rejects explicitly truncated or
filtered completions rather than inserting partial transcripts.
At the final time limit, the app reports that audio is not saved and must be recorded
again. It never promises an audio retry from history.
When clipboard protection is enabled, insertion backs up supported clipboard formats
and restores them if the clipboard has not changed.
Copied bitmap images are supported: they do not block Copy or insertion, and
clipboard protection restores the image after pasting text.
If a format cannot be backed up safely or the clipboard is unavailable, SayForge
leaves the original contents untouched and shows the copyable fallback card.
Explicit Copy and insertion with clipboard protection disabled also preserve supported
previous formats if writing fails. They leave the new text on the clipboard after success.
If the clipboard cannot be safely backed up, these operations report failure before clearing it.
Keyboard insertion can be confirmed when the same focused editor exposes a changed
text length. Unavailable or unchanged length, including equal-length replacements,
keeps the copyable fallback even if Windows accepted the input events.

## Speech engines

**Cloud API:** sends recorded audio directly to the configured provider. Only OpenAI-compatible HTTP endpoints are supported: multipart audio/transcriptions or chat audio. Protocol/model support determines hotwords. New profiles default to MP3 (64 kbps mono) for multipart and standard chat; existing and migrated profiles keep WAV or their selected format. Legacy chat always uses WAV. Endpoints rejecting MP3 require manually selecting WAV; there is no automatic codec retry. Users provide endpoint, model and optional API credentials and pay any provider charges directly. Existing OpenAI/Groq file profiles migrate to this interface; incompatible vendor/realtime profiles remain stored and require compatible endpoint setup.

**Local ASR:** offline recognition using transcribe.cpp v0.6.0 on the CPU. Voice Engine lists GigaAM-v4 RNN-T Q8_0 (recommended for Russian), Parakeet Ultra Q8_0, and a compatible Custom GGUF. Managed weights are downloaded only on request, with progress, cancellation and SHA-256 verification; valid existing files are reused. The selected model is preloaded and reused between recordings. Custom files remain in place and have no publisher checksum in the catalog. Local models use their built-in recognition behavior rather than cloud Transcription Prompt or hotword hints; existing text transforms and optional AI correction remain available. No automatic cloud fallback or streaming.

Cloud API remains the default. Retired local-mode settings migrate to Cloud API; older model files and settings remain on disk.

## Transcription prompts and personal data

- Standard chat sends Transcription Prompt as text alongside audio in one `user` message. A blank prompt uses the built-in transcription instruction. Legacy chat keeps the supported system-instruction shape and WAV-only audio. Multipart sends the prompt through `/audio/transcriptions`; hints and instruction handling depend on the model and endpoint. A blank multipart prompt uses the existing punctuation hint.
- Explicit `chat_standard` makes one ASR request. Existing `auto` protocol probing and multipart retry without an unsupported prompt are compatibility fallbacks, not correction calls. They do not emulate instruction support. Optional AI correction adds a separate, sequential chat completion request regardless of the ASR protocol.
- Cloud ASR profiles optionally accept free-text Reasoning Effort. The value is sent as `reasoning_effort` in chat requests without changing the model ID; blank values and older profiles omit it, leaving the provider default. Multipart audio/transcriptions never sends it. The same profile option applies to saved dictation and unsaved-profile tests.
- Editor text and selections are not read or sent to the provider. When AI correction is enabled,
  the ASR transcript is sent to the configured correction endpoint, which may incur extra latency
  and provider charges. If correction fails, times out, or returns empty output, the original ASR
  transcript is retained; explicitly truncated output is also rejected. Remote correction endpoints
  require HTTPS; HTTP is accepted only for loopback providers. Cancellation must not insert late results.
- Existing `systemInstruction` settings remain the Transcription Prompt. The separate AI correction
  uses the stored `cloudAi.*` credentials/prompt and `aiEnabled` switch. Historical presets and
  nonempty legacy `userPrompt` values remain stored/exportable but inactive.
- Settings and transcription history are stored locally. New recordings are not archived; older audio files and history remain untouched.
- Text history can be disabled. Settings exports exclude history and audio; older ZIP backups can still be restored after confirmation. Backups are local and initiated by the user.
- Legacy restore replaces archived settings/collections and matching audio files, preserving unrelated audio. Limits: 64 MiB JSON, 512 MiB per audio file, 8 GiB each for the ZIP file and extracted audio total, and 100,000 ZIP entries. Invalid archives are rejected; ordinary restore failures roll back database and audio changes. Process termination or power loss during restore is not covered by that rollback.
- The app uses `%LOCALAPPDATA%\com.oriapps.sayforge`. Protect audio, user transcripts, prompts and credentials.

## Scope and limitations

- Windows desktop only; English UI. Recognition-language support depends on the chosen engine.
- No hosted SayForge account, subscription or managed cloud storage.
- Meeting recording, system-audio capture and speaker diarization are outside the current scope.
- Application installation is via GitHub Releases. Newer signed releases support optional updates: check GitHub once at startup or manually from About; show the available version with **Update/Later**; never download or install without consent. A declined update can be offered on the next launch. A background check failure is silent; manual failures are reported. Startup from tray does not force-open the main window. Installation waits for any recording, processing, late text insertion or outstanding result card to finish. Older manual-only builds must be upgraded once with the GitHub installer.
- One Windows NSIS `.exe` installer offers current-user or all-users installation.
  The built-in selection requires administrator access in either mode. Installing
  for all users shares application binaries; settings, API keys and history remain
  separate for each Windows user.

## Open questions

- Supported minimum Windows version.
- Windows Authenticode code signing and minimum supported installer/upgrade scope.
- Future UI language support.
