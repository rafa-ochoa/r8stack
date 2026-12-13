---
id: recordings-stop-and-are-finalized-when-the-app-is-hidden-5e221a83
title: "Recordings stop and are finalized when the app is hidden"
date: 2026-11-10
kind: decision
status: approved
project: "recording-app-example"
scope: reusable
tags: [architecture, lifecycle]
approved_by: "Example Owner"
approved_at: 2026-11-10
record: adr
capabilities: [recording-lifecycle]
environments: [ios-safari-pwa, android-chrome-pwa]
sources: ["doc:examples/learning/recording-adr.json"]
format: r8stack-decision/v1
---

# Recordings stop and are finalized when the app is hidden

## Context

Illustrative fixture, not a record of a real product decision or observation. A voice-recording PWA, modeled on the recording lifecycle question in PER-398, had to say what happens to a recording when the person leaves the app, switches tabs, locks the screen or gets a call.

## Decision

When the app is hidden, the recording stops, the audio captured so far is finalized and saved, and the microphone is released. The person resumes by starting a new take.

## Rationale

It is the only behavior that can be checked the same way in both target environments, and it never leaves the microphone open without a visible app.

## Alternatives rejected

- **Keep recording in the background in the PWA**: No proof on a real device in either environment; an available API is not reliable behavior.
- **Build a native app first**: Migration cost before a single proof exists in the PWA.

## Uncertainty

Interruptions such as incoming calls are proven only on one environment.

## Sources

- doc: `examples/learning/recording-adr.json`

## Approval

Approved by Example Owner on 2026-11-10.
