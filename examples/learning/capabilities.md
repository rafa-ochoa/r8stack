# Architecture learning by capability

Proofs, platform limitations, ADRs and exceptions, by capability and target environment, as of 2026-12-10. A proof counts only for the environments it was observed in and until it expires. Links point to the original notes.

## offline-storage

| Environment | Record | Project | Note | Evidence |
| --- | --- | --- | --- | --- |
| ios-safari-pwa | capability-proof | photo-app-example | [Downloaded maps open offline after a restart](photo-app-example/2026-06-01-downloaded-maps-open-offline-after-a-restart.md) (2026-06-01, approved, project-specific) | expired |

## recording-lifecycle

| Environment | Record | Project | Note | Evidence |
| --- | --- | --- | --- | --- |
| android-chrome-pwa | capability-proof | recording-app-example | [Recording resumes after an incoming call](recording-app-example/2026-10-01-recording-resumes-after-an-incoming-call.md) (2026-10-01, approved, project-specific) | invalidated |
| ios-safari-pwa, android-chrome-pwa | adr | recording-app-example | [Recordings stop and are finalized when the app is hidden](recording-app-example/2026-11-10-recordings-stop-and-are-finalized-when-the-app-is-hidden.md) (2026-11-10, approved, reusable) | not-evidence |
| android-chrome-pwa | capability-proof | recording-app-example | [A hidden tab finalizes the recording and releases the microphone](recording-app-example/2026-11-12-a-hidden-tab-finalizes-the-recording-and-releases-the-microp.md) (2026-11-12, approved, project-specific) | current |
| ios-safari-pwa | platform-limitation | recording-app-example | [An installed PWA cannot keep capturing audio while the screen is locked](recording-app-example/2026-11-14-an-installed-pwa-cannot-keep-capturing-audio-while-the-scree.md) (2026-11-14, approved, reusable) | current |
| android-chrome-pwa | exception | recording-app-example | [Ship recording on Android only until an iOS proof exists](recording-app-example/2026-11-15-ship-recording-on-android-only-until-an-ios-proof-exists.md) (2026-11-15, approved, project-specific) | active-exception |
