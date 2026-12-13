export function first(names: string[], fallback: string): string {
  return names[0] ?? fallback!;
}
