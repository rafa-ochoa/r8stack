---
id: repository-docs-do-not-cite-video-sources-and-a-check-enforc-e0d0e1c7
title: "Repository docs do not cite video sources, and a check enforces it"
date: 2026-12-06
kind: decision
status: approved
project: "r8stack"
scope: project-specific
tags: [publication, guardrails]
approved_by: "repository owner"
approved_at: 2026-12-05
sources: ["linear:PER-395", "doc:docs/evaluations/guardrail-maintenance.md", "session:owner-thread-2026-12-05-2"]
format: r8stack-decision/v1
---

# Repository docs do not cite video sources, and a check enforces it

## Context

The owner asked that repository documentation never cite video creators or talks as sources, even when a ticket names them. One skill README still did. PER-395 used this rule to demonstrate the guardrail lifecycle.

## Decision

The video citation is removed from the skill README, and a test runs examples/guardrails/checks/no-video-sources.mjs over every tracked Markdown file.

## Rationale

The rule is the owner's. A check costs about 30 ms and stops the next citation at review instead of relying on memory.

## Alternatives rejected

- **Keep the citation and its link**: It breaks the owner's rule.
- **Keep the person's name without the link**: The rule asks to describe the idea without the person or the video.
- **Rely on review instead of a check**: The citation had already passed review once.

## Uncertainty

The check matches video links, not names. A citation by name only would still need review.

## Sources

- linear: `PER-395`
- doc: `docs/evaluations/guardrail-maintenance.md`
- session: `owner-thread-2026-12-05-2`

## Approval

Approved by repository owner on 2026-12-05.
