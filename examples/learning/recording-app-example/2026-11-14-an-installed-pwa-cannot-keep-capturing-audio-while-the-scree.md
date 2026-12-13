---
id: an-installed-pwa-cannot-keep-capturing-audio-while-the-scree-beca789e
title: "An installed PWA cannot keep capturing audio while the screen is locked"
date: 2026-11-14
kind: decision
status: approved
project: "recording-app-example"
scope: reusable
tags: [lifecycle]
approved_by: "Example Owner"
approved_at: 2026-11-14
record: platform-limitation
capabilities: [recording-lifecycle]
environments: [ios-safari-pwa]
observed_at: 2026-11-14
evidence_expires: 2027-02-14
sources: ["doc:examples/learning/recording-limit-ios.json"]
format: r8stack-decision/v1
---

# An installed PWA cannot keep capturing audio while the screen is locked

## Context

Illustrative fixture, not a record of a real product decision or observation. Observed while trying to repeat the Android proof on the second target environment.

## Decision

Locking the screen ended capture; the partial take was not finalized by the page.

## Rationale

Recorded so later projects find it before choosing a PWA for background audio.

## Alternatives rejected

- None recorded

## Uncertainty

Behavior may change with an operating system update; the evidence expires.

## Evidence

Observed 2026-11-14 in ios-safari-pwa. Revalidate after 2027-02-14. Proves nothing outside these environments.

## Sources

- doc: `examples/learning/recording-limit-ios.json`

## Approval

Approved by Example Owner on 2026-11-14.
