export function publicView(violations: Map<string, { seen: number; property: string }>) {
  return [...violations.values()].map(({ seen, ...violation }) => violation);
}
