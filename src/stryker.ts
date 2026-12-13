// Reuse Stryker mutation reports as candidate defects for regression proof.
// Stryker generates many mutants and marks one "killed" when any test fails;
// r8stack proof then checks one chosen mutant at a time: stable baseline,
// fixed test inputs, the intended assertion, and a clean restore. r8stack does
// not depend on Stryker; it only reads the JSON report Stryker writes
// (mutation-testing-report-schema, reporters: ["json"]).

import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

export interface StrykerLocation { start: { line: number; column: number }; end: { line: number; column: number } }

export interface StrykerMutant {
  id: string;
  mutatorName: string;
  replacement: string;
  status: string;
  location: StrykerLocation;
  killedBy?: string[];
  coveredBy?: string[];
}

export interface StrykerReport {
  schemaVersion: string;
  files: Record<string, { source: string; mutants: StrykerMutant[] }>;
  testFiles?: Record<string, { tests: { id: string; name: string }[] }>;
}

export interface MutantSummary {
  id: string;
  file: string;
  mutator: string;
  status: string;
  line: number;
  replacement: string;
  killed_by: string[];
}

export function validateStrykerReport(report: unknown): string[] {
  const value = report as Record<string, any>;
  if (value === null || typeof value !== 'object') return ['Stryker report must be a JSON object'];
  const violations: string[] = [];
  if (typeof value.schemaVersion !== 'string' || !value.schemaVersion.startsWith('1.')) violations.push('schemaVersion must be 1.x (mutation-testing-report-schema)');
  if (value.files === null || typeof value.files !== 'object') return [...violations, 'files is required'];
  for (const [file, entry] of Object.entries<any>(value.files)) {
    if (isAbsolute(file) || file.startsWith('..')) violations.push(`${file}: file keys must be relative to the Stryker project root`);
    if (typeof entry?.source !== 'string') violations.push(`${file}: source is required`);
    if (!Array.isArray(entry?.mutants)) { violations.push(`${file}: mutants must be an array`); continue; }
    for (const mutant of entry.mutants) {
      const location = mutant?.location;
      if (typeof mutant?.id !== 'string' || typeof mutant?.replacement !== 'string' || typeof mutant?.status !== 'string') violations.push(`${file}: every mutant needs id, replacement and status`);
      else if (![location?.start?.line, location?.start?.column, location?.end?.line, location?.end?.column].every(Number.isInteger)) violations.push(`${file}: mutant ${mutant.id} has no usable location`);
    }
  }
  return violations;
}

export async function readStrykerReport(path: string): Promise<StrykerReport> {
  const report = JSON.parse(await readFile(path, 'utf8'));
  const violations = validateStrykerReport(report);
  if (violations.length > 0) throw new Error(`invalid Stryker report ${path}:\n- ${violations.join('\n- ')}`);
  return report as StrykerReport;
}

export function listMutants(report: StrykerReport, statuses?: string[]): MutantSummary[] {
  const wanted = statuses?.map(status => status.toLowerCase());
  const mutants: MutantSummary[] = [];
  for (const [file, entry] of Object.entries(report.files)) {
    for (const mutant of entry.mutants) {
      if (wanted !== undefined && !wanted.includes(mutant.status.toLowerCase())) continue;
      mutants.push({ id: mutant.id, file, mutator: mutant.mutatorName, status: mutant.status, line: mutant.location.start.line, replacement: mutant.replacement, killed_by: mutant.killedBy ?? [] });
    }
  }
  return mutants.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.id.localeCompare(b.id, undefined, { numeric: true }));
}

export function findMutant(report: StrykerReport, id: string): { file: string; source: string; mutant: StrykerMutant } {
  for (const [file, entry] of Object.entries(report.files)) {
    const mutant = entry.mutants.find(candidate => candidate.id === id);
    if (mutant !== undefined) return { file, source: entry.source, mutant };
  }
  throw new Error(`mutant ${id} is not in the Stryker report`);
}

// Stryker locations are 1-based lines and 1-based columns, end exclusive.
export function applyMutant(source: string, mutant: StrykerMutant): string {
  const offset = (line: number, column: number) => {
    let index = 0;
    for (let current = 1; current < line; current += 1) {
      const next = source.indexOf('\n', index);
      if (next === -1) throw new Error(`mutant ${mutant.id} points past the end of the file`);
      index = next + 1;
    }
    return index + column - 1;
  };
  const start = offset(mutant.location.start.line, mutant.location.start.column);
  const end = offset(mutant.location.end.line, mutant.location.end.column);
  if (start < 0 || end < start || end > source.length) throw new Error(`mutant ${mutant.id} has an invalid location`);
  return `${source.slice(0, start)}${mutant.replacement}${source.slice(end)}`;
}
