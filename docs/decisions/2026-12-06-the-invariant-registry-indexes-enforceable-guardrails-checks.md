---
id: the-invariant-registry-indexes-enforceable-guardrails-checks-bb95ab76
title: "The invariant registry indexes enforceable-guardrails checks instead of enforcing policy"
date: 2026-12-06
kind: decision
status: proposed
project: "r8stack"
scope: reusable
tags: [guardrails, architecture]
approved_by: null
approved_at: null
sources: ["linear:PER-392", "doc:docs/evaluations/invariant-registry.md"]
format: r8stack-decision/v1
---

# The invariant registry indexes enforceable-guardrails checks instead of enforcing policy

## Context

PER-392 asked for a versioned registry of invariants with owners, exceptions and review dates, extending existing skill contracts rather than adding a competing policy system.

## Decision

Each registry rule names the verifier that enforces it (a frontend rule, a command, or manual review). The registry validates ownership, lifecycle, exceptions and conflicts, and enforces nothing itself.

## Rationale

The enforceable-guardrails skill already forbids a general-purpose policy engine and asks for checks close to the boundary they protect. An index keeps that design and adds what a team needs over time.

## Alternatives rejected

- **A rule engine that evaluates policies over the code**: It duplicates linters, tests and the frontend checks, and the skill rules it out.
- **Rules written into each SKILL.md**: Skill text is instructions for agents, not executable checks, and changing it needs skill-engineering.

## Uncertainty

Conflict detection compares declared subjects; rules about the same thing with different subjects are not detected.

## Sources

- linear: `PER-392`
- doc: `docs/evaluations/invariant-registry.md`

## Approval

Not approved yet. This note records a proposal, not a decision anyone signed off.
