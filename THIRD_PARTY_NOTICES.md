# Third-party licenses and attribution

## Upstream application source

- Source and copyright attribution: see the
  [License and third-party notices](README.md#license-and-third-party-notices)
  section in the README.
- Original application by Liu Qianglong (crosswk) and contributors.
- License: GNU Affero General Public License v3.0 (`LICENSE`).
- SayForge is a modified distribution of the original source. Git history
  and copyright attribution are deliberately preserved.

## MP3 encoding libraries

- `mp3lame-encoder` v0.2.5 — LGPL-3.0:
  https://github.com/DoumanAsh/mp3lame-encoder
- `mp3lame-sys` v0.1.11 — LGPL-3.0:
  https://github.com/DoumanAsh/mp3lame-sys
- LAME 3.100 is bundled by `mp3lame-sys`.
- On Windows, `mp3lame-sys` **statically links** the LAME C library.

**Before publishing executables:** review all third-party binary licenses
and satisfy the LGPL requirements concerning notices, source and the
ability to modify/relink the linked LGPL library. Providing an AGPL source
repository alone may not satisfy the LGPL static-linking obligations.

## Other dependencies and assets

- Other JavaScript and Rust dependencies retain their own licenses.
  Review the resolved dependency lists before distribution.
- The current icon artwork is maintained with its design source files under
  `assets/branding`.
- Bundled [transcribe.cpp v0.6.0](https://github.com/handy-computer/transcribe.cpp/tree/v0.6.0) is MIT licensed. Its official CPU/Vulkan Windows x64 archive includes GGML, miniz and Silero VAD notices; the complete upstream license directory is included in the installer resources. Runtime ASR uses the CPU backend. Model weights are not redistributed in the installer and are downloaded separately from pinned upstream model repositories. LAME remains linked for optional MP3 cloud input.
- Historic source and acknowledgements remain available in the Git history.

This notice is not a substitute for a complete distributable license inventory.
