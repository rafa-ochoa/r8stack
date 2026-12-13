// Verification integrity (PER-258). A receipt is only as trustworthy as the
// verification config that produced it. The trusted config is the one on the
// base branch, not the one in the agent-editable workspace: its checks are
// the required ones, and its protected_paths say which files (hooks,
// contracts, fixtures) may not change without someone else's approval.
//
// The answer is "trusted" or "blocked", with reasons. This is a tamper-evident
// check, not a security boundary: anything with write access to the
// repository and the receipt can forge both. The real boundary is a protected
// base branch plus CI that runs this check (see docs/evaluations/verification-cli.md).

import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256 } from './evidence.ts';
import type { Assessment, EvidenceReceipt } from './evidence.ts';
import { gitFields } from './git-paths.ts';
import { globToRegExp, hasIdentity, looksLikeAgent, sameIdentity } from './review-triggers.ts';
import type { VerifyConfig } from './runner.ts';

export interface PolicyApproval {
  revision: string;          // the exact commit whose policy change is approved
  paths: string[];           // the changed policy files this approval covers
  approved_by: string;
  approved_at: string;
  reason: string;
}

export interface TrustContext {
  cwd: string;
  trustedBase: string;       // commit on the protected base branch
  configPath: string;        // relative path of the verification config
  approvals?: PolicyApproval[];
  authors?: string[];        // everyone who authored or committed the change
  agents?: string[];         // identities that can never approve
  evidence?: Assessment;     // assessEvidence result (with artifactRoot) for the same receipt
}

export interface TrustAssessment {
  verdict: 'trusted' | 'blocked';
  reasons: string[];
  required_checks: string[];
  policy_changes: string[];
  approved_policy_changes: string[];
}


function git(cwd: string, args: string[]): { ok: boolean; out: string } {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, out: result.stdout };
}

export async function assessTrust(receipt: EvidenceReceipt | null, context: TrustContext): Promise<TrustAssessment> {
  const reasons: string[] = [];
  const result = (extra: Partial<TrustAssessment> = {}): TrustAssessment => ({ verdict: reasons.length === 0 ? 'trusted' : 'blocked', reasons, required_checks: [], policy_changes: [], approved_policy_changes: [], ...extra });
  if (receipt === null) { reasons.push('no receipt: there is no evidence to trust'); return result(); }
  if (context.evidence !== undefined && context.evidence.state === 'invalid') reasons.push(`the receipt is invalid (${context.evidence.violations.slice(0, 3).join('; ')}), for example a log that no longer matches its recorded hash`);

  const trusted = git(context.cwd, ['show', `${context.trustedBase}:${context.configPath}`]);
  if (!trusted.ok) { reasons.push(`the trusted base ${context.trustedBase.slice(0, 12)} has no ${context.configPath}; nothing defines which checks are required`); return result(); }
  let trustedConfig: VerifyConfig;
  try { trustedConfig = JSON.parse(trusted.out) as VerifyConfig; } catch { reasons.push(`${context.configPath} on the trusted base is not valid JSON`); return result(); }
  const required = trustedConfig.checks.map(check => check.id);
  const protectedGlobs = [context.configPath, ...(trustedConfig.protected_paths ?? [])].map(globToRegExp);

  if (receipt.trust === undefined) reasons.push('the receipt does not record which verification config ran');
  else {
    if (receipt.trust.config.path !== context.configPath) reasons.push(`the receipt ran ${receipt.trust.config.path}, not ${context.configPath}`);
    const current = await readFile(join(context.cwd, context.configPath)).then(sha256, () => null);
    if (current !== receipt.trust.config.sha256) reasons.push(`${context.configPath} changed after the receipt was produced`);
    for (const item of receipt.trust.protected) {
      const now = await readFile(join(context.cwd, item.path)).then(sha256, () => 'missing');
      if (now !== item.sha256) reasons.push(`protected file ${item.path} changed after the run`);
    }
  }

  // Checks the trusted config requires: missing or skipped means the evidence is not there.
  for (const id of required) {
    const check = receipt.checks.find(item => item.id === id);
    if (check === undefined) reasons.push(`check ${id} is required by the trusted config but was not run`);
    else if (check.status === 'skipped' || check.status === 'inconclusive') reasons.push(`check ${id} is required by the trusted config but was ${check.status}`);
  }

  // Policy files changed between the trusted base and the receipt's revision.
  const changed = gitFields(context.cwd, ['diff', '--name-only', '--no-renames', `${context.trustedBase}...${receipt.revision}`]);
  const policyChanges = changed.ok ? changed.fields.filter(path => protectedGlobs.some(glob => glob.test(path))).sort() : [];
  if (!changed.ok) reasons.push(`cannot compare ${receipt.revision.slice(0, 12)} with the trusted base`);
  const agents = context.agents ?? [];
  const authors = context.authors ?? [];
  const approved = new Set<string>();
  for (const approval of context.approvals ?? []) {
    if (approval === null || typeof approval !== 'object' || approval.revision !== receipt.revision) continue;
    if (!hasIdentity(approval.approved_by) || !Array.isArray(approval.paths) || !approval.paths.every(path => typeof path === 'string')) continue;
    if (looksLikeAgent(approval.approved_by, agents) || authors.some(author => sameIdentity(author, approval.approved_by))) continue;
    if (typeof approval.reason !== 'string' || approval.reason.trim() === '' || Number.isNaN(Date.parse(approval.approved_at))) continue;
    for (const path of approval.paths) approved.add(path);
  }
  const unapproved = policyChanges.filter(path => !approved.has(path));
  if (unapproved.length > 0) reasons.push(`verification policy changed without independent approval: ${unapproved.join(', ')}`);
  return result({ required_checks: required, policy_changes: policyChanges, approved_policy_changes: policyChanges.filter(path => approved.has(path)) });
}
