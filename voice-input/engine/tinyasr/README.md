# TinyASR for AAW Desktop

Source snapshot of [dkaraush/tinyasr at 8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0](https://github.com/dkaraush/tinyasr/tree/8bdecc4d2bdd3eb53f3c7961372f8b102ea86dd0), copied from the pinned Rust dependency. The source license is GPL-3.0-or-later. See LICENSE. Model files are separate and are not bundled in this directory.

AAW changes on 2026-12-29

- Cargo.toml is for the local library build. The parent application controls release settings.
- src/file.rs retains the unmodified full-context encoder output and frame map of a single completed utterance for one alternate contextual search. No audio is accepted after finish. Multi-piece, paragraph and end-of-turn-head paths do not use this shortcut.
- src/model.rs stores up to eight seconds of stream convolution rows. The filter bank prefix must match, including the right context. Recompute the three rows of left context at the splice and run all nonlocal layers in full-context mode.
- src/session.rs enables per-session frontend reuse. Only the same model instance and language can supply a prefix.

When updating the upstream snapshot, recheck convolution stride, feature window, padding and the streaming context before enabling reuse. Run these tests from desktop/voice-input with the staged zh model.

```powershell
cargo test --manifest-path engine/tinyasr/Cargo.toml --release --lib aaw_frontend -- --ignored
cargo test --release --locked --bin aaw-voice encoder_tests -- --ignored
```
