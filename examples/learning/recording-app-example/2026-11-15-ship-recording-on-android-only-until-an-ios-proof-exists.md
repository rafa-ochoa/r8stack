---
id: ship-recording-on-android-only-until-an-ios-proof-exists-02373929
title: "Ship recording on Android only until an iOS proof exists"
date: 2026-11-15
kind: decision
status: approved
project: "recording-app-example"
scope: project-specific
tags: [lifecycle]
approved_by: "Example Owner"
approved_at: 2026-11-15
record: exception
capabilities: [recording-lifecycle]
environments: [android-chrome-pwa]
expires_at: 2026-12-31
sources: ["doc:examples/learning/recording-exception.json"]
format: r8stack-decision/v1
---

# Ship recording on Android only until an iOS proof exists

## Context

Illustrative fixture, not a record of a real product decision or observation. Production work on recording was blocked for iOS by the limitation above.

## Decision

Recording ships on Android only, with iOS showing upload instead, until a proof exists or the exception expires.

## Rationale

Unblocks the proven environment without labeling the unproven one as proven.

## Alternatives rejected

- None recorded

## Uncertainty

none known

## Sources

- doc: `examples/learning/recording-exception.json`

## Approval

Approved by Example Owner on 2026-11-15.
