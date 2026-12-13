import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const evidenceKinds = new Set(['test', 'trace', 'screenshot', 'manual']);
const riskLevels = new Set(['low', 'medium', 'high']);
const criticalityLevels = new Set(['low', 'medium', 'high']);

export function validateFeatureMap(featureMap) {
  const violations = [];

  if (!isNonEmptyString(featureMap?.feature)) violations.push('feature must be a non-empty string');
  if (!isCommitRevision(featureMap?.revision)) violations.push('revision must be a 40-character Git commit SHA');
  if (!riskLevels.has(featureMap?.risk)) violations.push('risk must be low, medium, or high');

  if (!Array.isArray(featureMap?.flows) || featureMap.flows.length === 0) {
    violations.push('flows must include at least one user-observable flow');
    return violations;
  }

  const flowIds = new Set();
  featureMap.flows.forEach((flow, flowIndex) => {
    const prefix = `flows[${flowIndex}]`;
    if (!isNonEmptyString(flow?.id)) {
      violations.push(`${prefix}.id must be a non-empty string`);
    } else if (flowIds.has(flow.id)) {
      violations.push(`${prefix}.id must be unique`);
    } else {
      flowIds.add(flow.id);
    }

    if (!isNonEmptyString(flow?.outcome)) violations.push(`${prefix}.outcome must be a non-empty string`);
    if (!criticalityLevels.has(flow?.criticality)) {
      violations.push(`${prefix}.criticality must be low, medium, or high`);
    }
    validateVerification(flow?.verification, prefix, violations);
  });

  if (featureMap.behavior !== undefined) validateBehavior(featureMap.behavior, featureMap.flows, flowIds, violations);

  return violations;
}

// Optional behavior model: states, events, transitions and invariants for the
// same flows, kept inside the feature map so there is no second catalog.
function validateBehavior(behavior, flows, flowIds, violations) {
  const prefix = 'behavior';
  if (behavior === null || typeof behavior !== 'object' || Array.isArray(behavior)) {
    violations.push(`${prefix} must be an object`);
    return;
  }

  const states = collectIds(behavior.states, `${prefix}.states`, violations);
  const events = collectIds(behavior.events, `${prefix}.events`, violations);
  if (!states.has(behavior.initial)) violations.push(`${prefix}.initial must name a declared state`);

  const covered = new Set();
  const reachable = new Set(states.has(behavior.initial) ? [behavior.initial] : []);
  const transitions = Array.isArray(behavior.transitions) ? behavior.transitions : [];
  if (!Array.isArray(behavior.transitions) || transitions.length === 0) {
    violations.push(`${prefix}.transitions must include at least one transition`);
  }
  transitions.forEach((transition, index) => {
    const at = `${prefix}.transitions[${index}]`;
    if (!states.has(transition?.from)) violations.push(`${at}.from must name a declared state`);
    if (!states.has(transition?.to)) violations.push(`${at}.to must name a declared state`);
    if (!events.has(transition?.event)) violations.push(`${at}.event must name a declared event`);
    if (!flowIds.has(transition?.flow)) violations.push(`${at}.flow must name a flow id`);
    else covered.add(transition.flow);
  });

  // States reachable from the initial state through declared transitions.
  let grew = true;
  while (grew) {
    grew = false;
    for (const transition of transitions) {
      if (reachable.has(transition?.from) && states.has(transition?.to) && !reachable.has(transition.to)) {
        reachable.add(transition.to);
        grew = true;
      }
    }
  }
  for (const state of states) {
    if (!reachable.has(state)) violations.push(`${prefix}.states "${state}" is unreachable from the initial state`);
  }
  for (const event of events) {
    if (!transitions.some(transition => transition?.event === event)) {
      violations.push(`${prefix}.events "${event}" is not used by any transition`);
    }
  }

  if (!Array.isArray(behavior.invariants) || behavior.invariants.length === 0) {
    violations.push(`${prefix}.invariants must include at least one invariant`);
  } else {
    const invariantIds = new Set();
    behavior.invariants.forEach((invariant, index) => {
      const at = `${prefix}.invariants[${index}]`;
      if (!isNonEmptyString(invariant?.id)) violations.push(`${at}.id must be a non-empty string`);
      else if (invariantIds.has(invariant.id)) violations.push(`${at}.id must be unique`);
      else invariantIds.add(invariant.id);
      if (!isNonEmptyString(invariant?.statement)) violations.push(`${at}.statement must be a non-empty string`);
      if (!Array.isArray(invariant?.flows) || invariant.flows.length === 0) {
        violations.push(`${at}.flows must name at least one flow id`);
      } else {
        for (const flow of invariant.flows) {
          if (!flowIds.has(flow)) violations.push(`${at}.flows "${flow}" is not a flow id`);
          else covered.add(flow);
        }
      }
      validateVerification(invariant?.verification, at, violations);
    });
  }

  for (const flow of flows) {
    if (flow?.criticality === 'high' && flowIds.has(flow.id) && !covered.has(flow.id)) {
      violations.push(`flow "${flow.id}" is high criticality but no transition or invariant covers it`);
    }
  }
}

function collectIds(values, prefix, violations) {
  const ids = new Set();
  if (!Array.isArray(values) || values.length === 0) {
    violations.push(`${prefix} must include at least one id`);
    return ids;
  }
  values.forEach((value, index) => {
    if (!isNonEmptyString(value)) violations.push(`${prefix}[${index}] must be a non-empty string`);
    else if (ids.has(value)) violations.push(`${prefix}[${index}] must be unique`);
    else ids.add(value);
  });
  return ids;
}

function validateVerification(verification, prefix, violations) {
  if (!Array.isArray(verification) || verification.length === 0) {
    violations.push(`${prefix}.verification must include at least one evidence item`);
    return;
  }

  verification.forEach((evidence, evidenceIndex) => {
    const evidencePrefix = `${prefix}.verification[${evidenceIndex}]`;
    if (!evidenceKinds.has(evidence?.kind)) {
      violations.push(`${evidencePrefix}.kind must be test, trace, screenshot, or manual`);
      return;
    }

    if (evidence.kind === 'test' && !isNonEmptyString(evidence.command)) {
      violations.push(`${evidencePrefix} test evidence must include the command run`);
    }
    if (evidence.kind !== 'test' && !isNonEmptyString(evidence.path)) {
      violations.push(`${evidencePrefix} ${evidence.kind} evidence must include an artifact path`);
    }
    if (evidence.kind === 'screenshot' && !['recorded', 'unavailable', 'not-applicable'].includes(evidence.status)) {
      violations.push(`${evidencePrefix} screenshot evidence must use status recorded, unavailable, or not-applicable`);
    }
    if (evidence.kind !== 'screenshot' && !['passed', 'failed', 'recorded', 'unavailable', 'not-applicable'].includes(evidence.status)) {
      violations.push(`${evidencePrefix}.status must record the observed result`);
    }
  });
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isCommitRevision(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/i.test(value);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const featureMapPath = process.argv[2];
  if (featureMapPath === undefined) {
    console.error('Usage: node scripts/validate-feature-map.mjs <feature-map.json>');
    process.exitCode = 1;
  } else {
    try {
      const featureMap = JSON.parse(await readFile(featureMapPath, 'utf8'));
      const violations = validateFeatureMap(featureMap);
      if (violations.length > 0) {
        console.error(violations.map(violation => `- ${violation}`).join('\n'));
        process.exitCode = 1;
      } else {
        console.log('Feature map: valid');
      }
    } catch (error) {
      console.error(`Could not validate feature map: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
