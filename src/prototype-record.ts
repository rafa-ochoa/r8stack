// Prototype decision record (PER-355). A prototype answers one question with
// at most three variants, each with its own hypothesis, grounded in named
// references. Production work starts from an approved variant only; the
// fidelity check (PER-357) refuses to compare against anything else.

export interface PrototypeRecord {
  version: 1;
  feature: string;
  question: string;
  references: { kind: string; url?: string; note: string }[];
  variants: { id: string; summary: string; hypothesis: string }[];
  states: string[];
  decision: { status: 'proposed' | 'approved' | 'rejected'; variant?: string; approved_by?: string; approved_at?: string; reason?: string };
}

const text = (value: unknown, min = 1) => typeof value === 'string' && value.trim().length >= min;

export function validatePrototypeRecord(record: unknown): string[] {
  const value = record as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['record must be an object'];
  const violations: string[] = [];
  if (value.version !== 1) violations.push('version must be 1');
  if (!text(value.feature)) violations.push('feature is required');
  if (!text(value.question, 10)) violations.push('question must state what the prototype decides');
  if (!Array.isArray(value.references) || value.references.length === 0) violations.push('references must list at least one reference the variants respond to');
  else value.references.forEach((reference: any, index: number) => { if (!text(reference?.note, 10)) violations.push(`references[${index}].note must say what was taken from it`); });
  if (!Array.isArray(value.variants) || value.variants.length === 0 || value.variants.length > 3) violations.push('variants must list one to three variants');
  else {
    const ids = value.variants.map((variant: any) => variant?.id);
    if (new Set(ids).size !== ids.length) violations.push('variant ids must be unique');
    value.variants.forEach((variant: any, index: number) => {
      if (!text(variant?.id) || !text(variant?.summary)) violations.push(`variants[${index}] needs id and summary`);
      if (!text(variant?.hypothesis, 10)) violations.push(`variants[${index}].hypothesis must say what the variant bets on`);
    });
  }
  if (!Array.isArray(value.states) || value.states.length === 0 || value.states.some((state: unknown) => !text(state))) violations.push('states must list the states the prototype can show (for example empty, loading, loaded, error)');
  const decision = value.decision;
  if (decision === null || typeof decision !== 'object' || !['proposed', 'approved', 'rejected'].includes(decision.status)) violations.push('decision.status must be proposed, approved or rejected');
  else if (decision.status === 'approved') {
    if (!Array.isArray(value.variants) || !value.variants.some((variant: any) => variant?.id === decision.variant)) violations.push('decision.variant must name one of the variants');
    if (!text(decision.approved_by)) violations.push('decision.approved_by is required: approval comes from a person');
    if (!(typeof decision.approved_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(decision.approved_at))) violations.push('decision.approved_at must be a YYYY-MM-DD date');
    if (!text(decision.reason, 10)) violations.push('decision.reason must say why this variant');
  }
  return violations;
}

export function approvedVariant(record: PrototypeRecord): string | null {
  return validatePrototypeRecord(record).length === 0 && record.decision.status === 'approved' ? record.decision.variant ?? null : null;
}
