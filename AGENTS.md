# AGENTS.md

Instructions for coding agents working on SayForge.

## Project documents

- `README.md` — setup and basic usage.
- `PRODUCT.md` — capabilities, scope, UX rules and limitations.
- `ARCHITECTURE.md` — components, data flow and technical invariants.
- `CONTRIBUTING.md` and `THIRD_PARTY_NOTICES.md` — contribution and license requirements.

Read the relevant documents and actual code before changing behavior. Report conflicts or unknown decisions rather than guessing.

## Working rules

- Check Git status and preserve unrelated changes. Use focused branches and commits.
- Prefer minimal changes using existing patterns. Avoid speculative features or abstractions.
- Preserve existing settings, data formats, APIs and user-visible behavior unless explicitly changing them.
- Test relevant failure, cancellation and timeout paths, not just successful execution.
- Update `PRODUCT.md` for behavior or scope changes, `ARCHITECTURE.md` for technical decisions, and `README.md` for setup changes.

## Project constraints

- The Windows app lives in `client/` and uses React/TypeScript with Tauri 2/Rust.
- Supported transcription modes are `cloud_api` and `local_asr`; retired `local`/server settings migrate to Cloud API without deleting models.
- React services own recording and transcription orchestration; Rust handles native Windows integration, storage, native offline ASR and cloud provider calls.
- Recording run IDs must isolate cancellations and late responses. Never insert text from a stale run.
- Preserve focused-target probing and a copyable fallback when insertion fails or cannot be confirmed.
- Preserve the identity `com.oriapps.sayforge`, database `sayforge.db` and existing user data.
- The UI is English-only; speech recognition languages depend on the selected provider or model.
- Transcription Prompt accompanies cloud ASR audio. Optional AI correction is a distinct, user-enabled text-only provider call after ASR; never read editor text or selections for it.
- Protect audio, transcripts, editor text, API keys and backup credentials. Use synthetic test data; do not expose real content in logs or commits.
- Configure WebView2 browser arguments globally for windows sharing one environment.
- The new optional updater requires a signed published release channel; never download/install without user consent. Preserve existing NSIS installation modes and release signing-key secrecy.
- Respect AGPL-3.0 and third-party redistribution requirements, including LAME/LGPL.

## Validation

From `client/`:

```powershell
npm ci
npm run test
npm run lint
npm run i18n:check
npm run build
```

ESLint 10 uses `client/eslint.config.cjs`. The release workflow checks lint
before frontend tests and installer build.

For Rust changes, from the repository root:

```powershell
./.github/scripts/prepare-native-asr.ps1
cargo test --manifest-path client/src-tauri/Cargo.toml
```

Run the checks relevant to the change, plus `git diff --check`. Manually verify Windows-specific shortcut, audio, insertion, model and installer behavior when affected. Documentation-only edits do not require a build.

## Contribution workflow

- Follow CONTRIBUTING.md for every change. Open a PR from a separate branch; never push directly to the default branch.
- After opening the PR, wait for feedback from configured automated AI reviewers (currently Codex).
- Critically assess each finding. Fix valid issues, and explain rejected findings explicitly in the PR discussion.
- Check new reviews triggered by updates. Do not merge with unaddressed substantive findings.

## Automatic Code Review Rules

Report only high-confidence P0/P1 issues that:
- Cause significant functional regressions.
- Introduce security vulnerabilities or data loss.
- Can cause serious production failures.

Do not report:
- Style or formatting issues.
- Minor improvements or refactoring suggestions.
- Speculative edge cases.
- Low-impact bugs.
- Missing tests unless they expose a serious risk.

Every finding must describe a concrete failure scenario.
If no qualifying issues exist, report no findings.

## CI/CD storage policy

- Do not use GitHub Actions workflow artifacts (`actions/upload-artifact`, `actions/download-artifact`, or equivalent uploads) for routine builds, tests, diagnostics, or releases. Keep temporary files on the runner; use job logs and step summaries for diagnostics.
- Build, test, sign and publish the actual distribution files directly to the intended release destination from the same job when possible. Preserve all existing tests, signing and release verification. Do not store redundant copies in Actions.
- If cross-job file transfer is genuinely required and cannot be safely eliminated, explain the need and obtain the owner's approval before introducing an artifact upload. Do not add it as a default. Dependency caches are separate; preserve useful caches and avoid unnecessary storage.
