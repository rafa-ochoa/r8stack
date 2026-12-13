// Design-contract checks for the frontend verifier (PER-349).
// A project declares its semantic tokens (colors, radii, spacing, font sizes).
// Computed styles outside that set are deterministic findings: they are
// measured against a contract the project wrote down, not against taste.
// Exceptions need a selector and a written reason. Composition signals
// (cards nested in cards, decorative gradients) are heuristic: a person
// decides whether they add value.

import type { Finding } from './frontend-check.ts';

export interface DesignTokens {
  colors?: string[];
  radii?: (number | string)[];
  spacing?: number[];
  font_sizes?: number[];
}
export interface DesignException { selector: string; reason: string; properties?: string[] }
export interface DesignConfig {
  tokens?: DesignTokens;
  exceptions?: DesignException[];
  composition?: boolean;
  pages?: string[];
}

type AddFinding = (rule: string, kind: Finding['kind'], message: string, extra?: Partial<Finding>) => void;

export function validateDesignConfig(value: unknown, pageIds: string[]): string[] {
  if (value === undefined) return [];
  const design = value as Record<string, any>;
  if (design === null || typeof design !== 'object') return ['design must be an object'];
  const violations: string[] = [];
  const tokens = design.tokens;
  if (tokens !== undefined) {
    if (tokens === null || typeof tokens !== 'object') violations.push('design.tokens must be an object');
    else {
      if (tokens.colors !== undefined && (!Array.isArray(tokens.colors) || tokens.colors.some((c: unknown) => typeof c !== 'string'))) violations.push('design.tokens.colors must be a list of CSS colors');
      for (const key of ['spacing', 'font_sizes']) if (tokens[key] !== undefined && (!Array.isArray(tokens[key]) || tokens[key].some((n: unknown) => typeof n !== 'number' || n < 0))) violations.push(`design.tokens.${key} must be a list of pixel values`);
      if (tokens.radii !== undefined && (!Array.isArray(tokens.radii) || tokens.radii.some((r: unknown) => !(typeof r === 'number' && r >= 0) && !(typeof r === 'string' && /^\d+(\.\d+)?%$/.test(r))))) violations.push('design.tokens.radii must be pixel values or percentages such as "50%"');
    }
  }
  if (design.exceptions !== undefined) {
    if (!Array.isArray(design.exceptions)) violations.push('design.exceptions must be a list');
    else design.exceptions.forEach((exception: any, index: number) => {
      if (typeof exception?.selector !== 'string' || exception.selector.trim() === '') violations.push(`design.exceptions[${index}].selector is required`);
      if (typeof exception?.reason !== 'string' || exception.reason.trim().length < 10) violations.push(`design.exceptions[${index}].reason must explain the exception (at least 10 characters)`);
    });
  }
  if (design.composition !== undefined && typeof design.composition !== 'boolean') violations.push('design.composition must be true or false');
  if (design.pages !== undefined) {
    if (!Array.isArray(design.pages)) violations.push('design.pages must be a list of page ids');
    else for (const id of design.pages) if (!pageIds.includes(id)) violations.push(`design.pages names unknown page ${id}`);
  }
  if (tokens === undefined && design.composition !== true) violations.push('design needs tokens, composition: true, or both');
  return violations;
}

interface TokenViolation { property: string; value: string; count: number; example: string }

export async function checkDesign(page: any, design: DesignConfig, add: AddFinding): Promise<{ exceptionsApplied: number }> {
  const result = await page.evaluate(({ tokens, exceptions, composition }: { tokens: DesignTokens | null; exceptions: DesignException[]; composition: boolean }) => {
    const describe = (element: Element) => element.tagName.toLowerCase() + (element.id ? `#${element.id}` : '') + (typeof element.className === 'string' && element.className.trim() ? `.${element.className.trim().split(/\s+/).join('.')}` : '');
    const probe = document.createElement('i');
    document.body.appendChild(probe);
    const normalize = (color: string) => { probe.style.color = ''; probe.style.color = color; return getComputedStyle(probe).color; };
    const colors = new Set((tokens?.colors ?? []).map(normalize));
    probe.remove();
    const transparent = (value: string) => value === 'rgba(0, 0, 0, 0)' || value === 'transparent';
    const radii = (tokens?.radii ?? []).map(String);
    const near = (value: number, list: number[]) => list.some(token => Math.abs(token - value) < 0.5);
    const violations = new Map<string, { property: string; value: string; count: number; example: string; seen: Set<Element> }>();
    const exceptedElements = new Set<Element>();
    const record = (property: string, value: string, element: Element) => {
      const key = `${property}|${value}`;
      const existing = violations.get(key);
      if (existing === undefined) violations.set(key, { property, value, count: 1, example: describe(element), seen: new Set([element]) });
      else if (!existing.seen.has(element)) { existing.seen.add(element); existing.count += 1; }
    };
    const elements = [document.body, ...document.querySelectorAll('body *')].filter(element => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && !['SCRIPT', 'STYLE', 'TEMPLATE'].includes(element.tagName);
    });
    const excepted = (element: Element, property: string) => exceptions.some(exception => element.closest(exception.selector) !== null && (exception.properties === undefined || exception.properties.includes(property)));
    const check = (element: Element, property: string, value: string, allowed: boolean) => {
      if (allowed) return;
      if (excepted(element, property)) { exceptedElements.add(element); return; }
      record(property, value, element);
    };
    if (tokens !== null) for (const element of elements) {
      const style = getComputedStyle(element);
      const hasText = [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== '');
      if (tokens.colors !== undefined) {
        if (hasText) check(element, 'color', style.color, colors.has(style.color));
        if (!transparent(style.backgroundColor)) check(element, 'background-color', style.backgroundColor, colors.has(style.backgroundColor));
        for (const side of ['top', 'right', 'bottom', 'left']) {
          const width = parseFloat(style.getPropertyValue(`border-${side}-width`));
          const color = style.getPropertyValue(`border-${side}-color`);
          if (width > 0 && style.getPropertyValue(`border-${side}-style`) !== 'none' && !transparent(color)) { check(element, 'border-color', color, colors.has(color)); break; }
        }
      }
      if (tokens.radii !== undefined) {
        for (const corner of ['top-left', 'top-right', 'bottom-right', 'bottom-left']) {
          const raw = style.getPropertyValue(`border-${corner}-radius`).split(' ')[0];
          if (raw === '0px') continue;
          const allowed = raw.endsWith('%') ? radii.includes(raw) : near(parseFloat(raw), (tokens.radii as (number | string)[]).filter((r): r is number => typeof r === 'number'));
          check(element, 'border-radius', raw, allowed);
        }
      }
      if (tokens.spacing !== undefined) {
        const values = ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'].map(property => [property, style.getPropertyValue(property)]);
        if (/flex|grid/.test(style.display)) values.push(['row-gap', style.rowGap], ['column-gap', style.columnGap]);
        for (const [property, raw] of values) {
          if (raw === 'normal' || raw === '0px') continue;
          check(element, property.replace(/-(top|right|bottom|left)$/, ''), raw, near(parseFloat(raw), tokens.spacing));
        }
      }
      if (tokens.font_sizes !== undefined && hasText) check(element, 'font-size', style.fontSize, near(parseFloat(style.fontSize), tokens.font_sizes));
    }
    const nested: string[] = [];
    const gradients: string[] = [];
    if (composition) {
      const card = (element: Element) => {
        const style = getComputedStyle(element);
        const bordered = ['top', 'right', 'bottom', 'left'].every(side => parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0);
        return parseFloat(style.borderTopLeftRadius) > 0 && (style.boxShadow !== 'none' || bordered) && (!transparent(style.backgroundColor) || bordered);
      };
      for (const element of elements) {
        if (card(element)) {
          let ancestor = element.parentElement;
          while (ancestor !== null && !card(ancestor)) ancestor = ancestor.parentElement;
          if (ancestor !== null && nested.length < 5) nested.push(`${describe(element)} inside ${describe(ancestor)}`);
        }
        if (getComputedStyle(element).backgroundImage.includes('gradient(') && gradients.length < 5) gradients.push(describe(element));
      }
    }
    return { violations: [...violations.values()].map(({ seen, ...violation }) => violation), exceptionsApplied: exceptedElements.size, nested, gradients };
  }, { tokens: design.tokens ?? null, exceptions: design.exceptions ?? [], composition: design.composition === true });

  for (const violation of (result.violations as TokenViolation[]).slice(0, 10)) {
    add('design-token', 'deterministic', `${violation.property} ${violation.value} is not a declared token (${violation.count} element${violation.count === 1 ? '' : 's'}); use a token or record an exception with its reason`, { selector: violation.example });
  }
  if (result.violations.length > 10) add('design-token', 'deterministic', `${result.violations.length - 10} more off-token values not listed`);
  for (const pair of result.nested) add('nested-cards', 'heuristic', 'a card sits inside another card; group with whitespace unless the nesting carries meaning', { selector: pair });
  for (const selector of result.gradients) add('decorative-gradient', 'heuristic', 'gradient background; keep it only if it serves the product, not as default decoration', { selector });
  return { exceptionsApplied: result.exceptionsApplied };
}
