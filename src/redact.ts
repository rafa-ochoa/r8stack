// Secret redaction shared by the runner, receipts and adapters.
// Patterns are deliberately conservative: a false positive hides harmless text,
// a false negative leaks a credential into an artifact.

const secretPatterns: Array<[string, RegExp]> = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g],
  ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g],
  ['openai-key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g],
  ['aws-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
  ['bearer', /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/g],
  ['url-credentials', /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s@/]+@/gi],
  ['assignment', /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY)[A-Z0-9_]*)\s*([=:])\s*("[^"\n]*"|'[^'\n]*'|[^\s"'\n]+)/gi]
];

export const REDACTED = '[REDACTED]';

export function redact(text: string, extraSecrets: readonly string[] = []): string {
  let result = text;
  for (const secret of extraSecrets) {
    if (secret.length >= 4) result = result.split(secret).join(REDACTED);
  }
  for (const [name, pattern] of secretPatterns) {
    result = result.replace(pattern, (...match: string[]) => {
      if (name === 'bearer') return `${match[1]} ${REDACTED}`;
      if (name === 'url-credentials') return `${match[1]}${REDACTED}@`;
      if (name === 'assignment') return `${match[1]}${match[2]}${REDACTED}`;
      return REDACTED;
    });
  }
  return result;
}

export function findSecretLikeValues(text: string): string[] {
  const kinds: string[] = [];
  for (const [name, pattern] of secretPatterns) {
    pattern.lastIndex = 0;
    const matches = text.match(pattern) ?? [];
    // An assignment whose value is already redacted is not a leak.
    if (matches.some(match => !match.includes(REDACTED))) kinds.push(name);
  }
  return kinds;
}

// Values of environment variables whose names look secret, so the runner can
// redact them even when they do not match a known token shape.
export function secretEnvironmentValues(environment: NodeJS.ProcessEnv): string[] {
  return Object.entries(environment)
    .filter(([name, value]) => value !== undefined && value.length >= 8 && /SECRET|TOKEN|PASSWORD|API_KEY|APIKEY|PRIVATE_KEY|CREDENTIAL/i.test(name))
    .map(([, value]) => value as string);
}
