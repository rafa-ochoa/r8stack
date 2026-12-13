export function port(config: { port?: number }): number {
  return config.port ?? 8080;
}
