// Component provenance manifest (PER-349). Before outside UI code enters a
// project, the manifest records where it came from, its license, attribution,
// maintenance check and why it is worth adapting. The validator reads local
// files only: it does not fetch registries, install or buy anything.

export const PROVENANCE_FORMAT = 'r8stack-provenance-report/v1';
export const DEFAULT_ALLOWED_LICENSES = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC'];

export interface ProvenanceComponent {
  name: string;
  kind: 'npm' | 'copied' | 'reference';
  source: string;
  license?: string;
  version?: string;
  files?: string[];
  attribution?: { required: boolean; location?: string };
  justification?: { functional?: string; visual?: string };
  maintenance?: { checked_at?: string; last_release?: string; notes?: string };
  cost?: 'free' | 'paid';
  owner_approval?: string;
}

export interface ProvenanceManifest {
  version: 1;
  allowed_licenses?: string[];
  watch?: string[];
  max_review_age_days?: number;
  components: ProvenanceComponent[];
}

export interface ProvenanceFinding { rule: string; kind: 'deterministic' | 'heuristic'; component: string; message: string }
export interface ProvenanceReport {
  format: typeof PROVENANCE_FORMAT;
  verdict: 'passed' | 'failed';
  components: number;
  findings: ProvenanceFinding[];
}

const isDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
const filled = (value: unknown) => typeof value === 'string' && value.trim().length >= 10;

export function validateProvenanceManifest(manifest: unknown): string[] {
  const value = manifest as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['manifest must be an object'];
  const violations: string[] = [];
  if (value.version !== 1) violations.push('version must be 1');
  for (const key of ['allowed_licenses', 'watch']) if (value[key] !== undefined && (!Array.isArray(value[key]) || value[key].some((item: unknown) => typeof item !== 'string'))) violations.push(`${key} must be a list of strings`);
  if (value.max_review_age_days !== undefined && !(Number.isInteger(value.max_review_age_days) && value.max_review_age_days > 0)) violations.push('max_review_age_days must be a positive integer');
  if (!Array.isArray(value.components)) violations.push('components must be a list (it may be empty)');
  else value.components.forEach((component: any, index: number) => {
    const where = `components[${index}]`;
    if (typeof component?.name !== 'string' || component.name === '') violations.push(`${where}.name is required`);
    if (!['npm', 'copied', 'reference'].includes(component?.kind)) violations.push(`${where}.kind must be npm, copied or reference`);
    if (typeof component?.source !== 'string' || !/^https?:\/\//.test(component.source)) violations.push(`${where}.source must be the URL the code or idea came from`);
  });
  return violations;
}

function matches(pattern: string, name: string): boolean {
  const expression = new RegExp(`^${pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`, 's');
  return expression.test(name);
}

export function checkProvenance(manifest: ProvenanceManifest, options: { packageJson?: Record<string, any> | null; today?: Date } = {}): ProvenanceReport {
  const violations = validateProvenanceManifest(manifest);
  if (violations.length > 0) throw new Error(`invalid provenance manifest:\n- ${violations.join('\n- ')}`);
  const findings: ProvenanceFinding[] = [];
  const add = (rule: string, kind: ProvenanceFinding['kind'], component: string, message: string) => findings.push({ rule, kind, component, message });
  const allowed = manifest.allowed_licenses ?? DEFAULT_ALLOWED_LICENSES;
  const today = options.today ?? new Date();
  const maxAge = manifest.max_review_age_days ?? 180;
  const installed = { ...(options.packageJson?.dependencies ?? {}), ...(options.packageJson?.devDependencies ?? {}) } as Record<string, string>;

  for (const component of manifest.components) {
    const name = component.name;
    if (component.kind === 'reference') {
      // Inspiration only: no code enters the project, so license and maintenance do not apply.
      if (component.files !== undefined && component.files.length > 0) add('provenance:reference-has-code', 'deterministic', name, 'a reference lists files; copied code must be declared as kind "copied" with its license');
      continue;
    }
    if (component.license === undefined || component.license === '') add('provenance:license', 'deterministic', name, 'license is missing; read the exact license before importing');
    else if (!allowed.includes(component.license)) add('provenance:license', 'deterministic', name, `license ${component.license} is not in the allowed list (${allowed.join(', ')}); needs an owner decision`);
    if (component.version === undefined || component.version === '') add('provenance:version', 'deterministic', name, 'pin the exact version or commit the code came from');
    if (component.attribution === undefined) add('provenance:attribution', 'deterministic', name, 'state whether the license requires attribution');
    else if (component.attribution.required && (component.attribution.location ?? '') === '') add('provenance:attribution', 'deterministic', name, 'attribution is required but no location is recorded');
    if (!filled(component.justification?.functional)) add('provenance:justification', 'deterministic', name, 'explain what it does for users that the existing component base does not');
    if (!filled(component.justification?.visual)) add('provenance:justification', 'deterministic', name, 'explain how it is adapted to the product\'s tokens and identity');
    if (component.cost === 'paid' && !filled(component.owner_approval)) add('provenance:paid', 'deterministic', name, 'paid component without a recorded owner approval; nothing is bought by default');
    if (component.kind === 'copied' && (component.files === undefined || component.files.length === 0)) add('provenance:files', 'deterministic', name, 'list the files the copied code lives in');
    if (component.kind === 'npm' && options.packageJson != null && installed[name] === undefined) add('provenance:not-installed', 'heuristic', name, 'declared but not in package.json; fine while evaluating, update the manifest if it is dropped');
    const checked = component.maintenance?.checked_at;
    if (!isDate(checked)) add('provenance:maintenance', 'deterministic', name, 'record when maintenance and open issues were checked (maintenance.checked_at, YYYY-MM-DD)');
    else if ((today.getTime() - Date.parse(checked!)) / 86_400_000 > maxAge) add('provenance:maintenance', 'heuristic', name, `maintenance last checked ${checked}, more than ${maxAge} days ago; check again`);
  }

  if (options.packageJson != null) {
    const declared = new Set(manifest.components.filter(component => component.kind === 'npm').map(component => component.name));
    for (const dependency of Object.keys(installed)) {
      if ((manifest.watch ?? []).some(pattern => matches(pattern, dependency)) && !declared.has(dependency)) add('provenance:undeclared', 'deterministic', dependency, 'UI dependency installed without a provenance entry');
    }
  }

  return { format: PROVENANCE_FORMAT, verdict: findings.some(finding => finding.kind === 'deterministic') ? 'failed' : 'passed', components: manifest.components.length, findings };
}
