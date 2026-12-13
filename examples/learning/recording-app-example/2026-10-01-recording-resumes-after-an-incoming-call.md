---
id: recording-resumes-after-an-incoming-call-4f1439be
title: "Recording resumes after an incoming call"
date: 2026-10-01
kind: decision
status: approved
project: "recording-app-example"
scope: project-specific
tags: [lifecycle]
approved_by: "Example Owner"
approved_at: 2026-10-01
record: capability-proof
capabilities: [recording-lifecycle]
environments: [android-chrome-pwa]
observed_at: 2026-10-01
evidence_expires: 2027-01-01
invalidated_by: "a browser update changed how audio focus returns after a call"
sources: ["doc:examples/learning/recording-call-proof.json"]
format: r8stack-decision/v1
---

# Recording resumes after an incoming call

## Context

Illustrative fixture, not a record of a real product decision or observation. An earlier proof, kept to show how invalidated evidence stays in the history.

## Decision

After a call ended, capture resumed in the same take.

## Rationale

Recorded at the time with steps and revision.

## Alternatives rejected

- None recorded

## Uncertainty

none known

## Evidence

Observed 2026-10-01 in android-chrome-pwa. Revalidate after 2027-01-01. Proves nothing outside these environments.

## Sources

- doc: `examples/learning/recording-call-proof.json`

## Approval

Approved by Example Owner on 2026-10-01.
