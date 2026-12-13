export function readPort(config: Record<string, string>): number {
  return (config as any).port;
}
