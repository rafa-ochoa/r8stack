// Connect feature-map flows to the runner's allowlisted checks.
// A check in r8stack.verify.json may list the flow ids it verifies. This module
// joins those ids with a feature map and a receipt, so each user-observable flow
// reports the runner evidence behind it instead of an agent writing a new script
// or a status by hand. The feature-map format itself is unchanged.

import type { Assessment, EvidenceReceipt } from './evidence.ts';
import type { VerifyConfig } from './runner.ts';

export type FlowStatus = 'verified' | 'failed' | 'unverified' | 'no-runner-check';

export interface FlowReport {
  id: string;
  criticality: string;
  status: FlowStatus;
  checks: { id: string; status: string }[];
  reason: string;
}

export interface FlowLinkReport {
  flows: FlowReport[];
  violations: string[];
  verdict: 'verified' | 'failed' | 'incomplete';
}

interface FeatureMapLike {
  flows?: { id?: unknown; criticality?: unknown }[];
}

export function linkFlows(featureMap: FeatureMapLike, config: VerifyConfig, receipt: EvidenceReceipt | null, assessment: Assessment): FlowLinkReport {
  const flowIds = new Set((featureMap.flows ?? []).map(flow => flow.id).filter((id): id is string => typeof id === 'string'));
  const violations = config.checks.flatMap(check => (check.flows ?? [])
    .filter(flow => !flowIds.has(flow))
    .map(flow => `check ${check.id} names flow ${flow}, which is not in the feature map`));

  const flows = (featureMap.flows ?? []).filter(flow => typeof flow.id === 'string').map(flow => {
    const id = flow.id as string;
    const linked = config.checks.filter(check => check.flows?.includes(id));
    const checks = linked.map(check => ({ id: check.id, status: receipt?.checks.find(result => result.id === check.id)?.status ?? 'not-run' }));
    const base = { id, criticality: String(flow.criticality ?? 'unknown'), checks };
    if (linked.length === 0) return { ...base, status: 'no-runner-check' as const, reason: 'no allowlisted check names this flow; its evidence is outside the runner' };
    if (assessment.state !== 'current') return { ...base, status: 'unverified' as const, reason: `evidence is ${assessment.state} for this revision` };
    if (checks.some(check => ['failed', 'error', 'timed-out'].includes(check.status))) return { ...base, status: 'failed' as const, reason: 'a linked check did not pass' };
    if (checks.every(check => check.status === 'passed') && assessment.verdict === 'passed') return { ...base, status: 'verified' as const, reason: 'every linked check passed at this revision' };
    return { ...base, status: 'unverified' as const, reason: 'a linked check was not run, skipped or inconclusive, or the receipt is not revision-bound' };
  });

  const verdict = violations.length > 0 ? 'incomplete'
    : flows.some(flow => flow.status === 'failed') ? 'failed'
    : flows.length > 0 && flows.every(flow => flow.status === 'verified') ? 'verified'
    : 'incomplete';
  return { flows, violations, verdict };
}
