---
id: pilot-products-stay-named-in-the-public-repository-a1dc4e86
title: "Pilot products stay named in the public repository"
date: 2026-12-06
kind: decision
status: approved
project: "r8stack"
scope: project-specific
tags: [publication, evidence]
approved_by: "repository owner"
approved_at: 2026-12-06
sources: ["doc:docs/evaluations/frontend-quality.md", "session:owner-thread-2026-12-06-2"]
format: r8stack-decision/v1
---

# Pilot products stay named in the public repository

## Context

The frontend checks (PER-261) were piloted on three of the owner's products. The records in docs/evaluations named them, and the question was whether a public repository should.

## Decision

Mempo, Flama and Alineo stay named in the public repository. No product code, screenshots or bug details go there; those stay in private notes.

## Rationale

Named products make the pilot evidence checkable and show the checks ran on real work, while keeping code and defects private protects the products.

## Alternatives rejected

- **Anonymize the products as Product A, B and C**: The pilot loses most of its value as evidence, and the owner prefers real names.
- **Remove the pilot from the public records**: It hides the only real-product results the frontend checks have.

## Uncertainty

Whether a future collaborator or customer of those products expects them not to appear in a public tool repository.

## Sources

- doc: `docs/evaluations/frontend-quality.md`
- session: `owner-thread-2026-12-06-2`

## Approval

Approved by repository owner on 2026-12-06.
