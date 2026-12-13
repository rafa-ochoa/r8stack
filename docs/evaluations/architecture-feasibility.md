# Architecture feasibility gate

Tracking: PER-398. Status: implemented, local only. Input: an approved [refinement record](requirement-refinement.md). Output: a gate the [verification contract](verification-contract.md) reads as `feasibility:<capability>`.

Some requirements decide the architecture before any code: "recording keeps going with the screen locked" can rule out an installed web app on one phone and not on another. Finding that out after the build is the most expensive way. The gate compares at least two candidate architectures against each critical capability, per target platform and OS version, using dated documentation and minimal proofs on representative environments.

```bash
node bin/r8stack.ts feasibility --record examples/feasibility/recording-lifecycle.feasibility.json [--out .r8stack/feasibility] [--json]
```

Code: [`src/feasibility.ts`](../../src/feasibility.ts). Example: [`examples/feasibility/`](../../examples/feasibility/README.md). Exit 0 when production is allowed for the recommended alternative, 2 while it is blocked, 1 for an invalid record.

## The record (`r8stack-feasibility/v1`)

- `targets`: platform, OS version, browser and install mode to support.
- `alternatives` (at least two): summary, lifecycle constraints, cost, migration impact, dependency versions, and documentation. Each document has a URL, publisher, kind (`primary-doc`, `vendor-issue`, `standard`, `secondary`), the date it was read, the versions it applies to, the claim, whether it shows the platform is `capable` or documents a `limitation`, and optionally the intent answer under which it matters (`applies_when`).
- `proofs`: capability, alternative, target, the environment (`real-device`, `target-environment`, `emulator`, `simulator`, `desktop-browser`, `mock`), the 40-character revision of the proof code, the hash of the capability it proved, dependencies, the intent answers it assumed, steps, expected, observed, outcome, artifacts and limitations.
- `exceptions`: a person accepts a missing proof for a scope, for at most 60 days.
- `recommendation` and an `adr` (proposed, accepted or rejected; it cannot be accepted while the requirements are not approved).

## How a cell is decided

For each capability × alternative × target:

1. **Not applicable** when the capability does not target that platform, or is optional.
2. **Stale proofs are dropped**: the capability's requirements changed (hash), dependencies changed, the proof was made on another prototype commit than the alternative's `prototype_revision` (or the alternative names none), it is older than `max_proof_age_days` (90 by default, a target can set its own), a device proof ran on another platform or OS major version, or it assumed an intent answer that is not the approved one. Only that capability's proofs go stale. The prototype-commit and age rules come from PER-263 and were restored after the merge of the two feasibility gates.
3. **Inconclusive** while an intent question that decides the expected behaviour is open.
4. **Blocked** on an observed failure on a representative environment.
5. **Pass** on an observed pass on a representative environment. When the capability needs real-device proof, simulators, emulators, desktop browsers and mocks are recorded but never pass it.
6. **Blocked** on a documented limitation from a non-secondary source that applies to the approved intent, until a real-device proof refutes it.
7. Otherwise **inconclusive**: documentation that says an API exists is not proof that it behaves; availability is not behavioural reliability.
8. A valid exception turns a non-passing cell into **excepted**, reported as an exception, never as a proof.

Production work is allowed only for the recommended alternative, with approved intent, a valid record, and no critical cell blocked or inconclusive. While blocked, research, isolated prototypes and proofs, and work outside the blocked capabilities and paths stay allowed.

## The example: recording with the screen locked

The [example](../../examples/feasibility/README.md) compares an installed web app with native apps on iOS 26 and Android 16 for the refinement record in [`examples/requirements/recording-lifecycle.json`](../../examples/requirements/recording-lifecycle.json).

- **Documentation (read 2026-12-10).** Apple documents the audio background mode for native apps; Android documents foreground services of type microphone and that they cannot be started from the background. WebKit bug 226620 records a WebKit engineer saying capture on iOS is muted in the background unless the host app declares the audio background mode, and a 2024 report that the microphone stops in a home-screen web app.
- **Proof run here.** [`proofs/recording-lifecycle-browser.mjs`](../../examples/feasibility/proofs/recording-lifecycle-browser.mjs) records with a fake microphone in headless Chromium, switches tabs, freezes the page through the DevTools protocol, reloads, and reads IndexedDB. Observed: headless Chromium never hid or froze the page, so the run says nothing about backgrounding; 17 of 17 one-second chunks survived the reload. Both are recorded as `desktop-browser` proofs: one inconclusive, one passed but not representative.
- **Result today.** The owner has not answered whether recording should continue or stop and save when the screen locks, so every critical cell is inconclusive and production work on the recorder is blocked; research and real-device proofs are allowed.
- **If the answer is "continue"** (tested): the web app is blocked on iOS by the documented limitation, and the native app is inconclusive until a real-device proof. **If it is "stop and save"**: the limitation does not apply; both alternatives need real-device proofs of persistence.

## Compared with architecture review skills

Architecture review skills in other catalogs recommend a design from reading the code and the docs. The gate adds what they leave out: documentation with dates and versions, proofs that say which environment ran them, a rule that a simulator or a desktop browser never proves phone behaviour, and a scope for what is blocked so unrelated work keeps going.

## Limits

- No real-device proof has been run; that needs a phone and the owner's answer to the intent question.
- The gate trusts the recorded proof; it does not run phones. Artifacts carry SHA-256 hashes so a run can be traced.
- OS staleness compares major versions only.
