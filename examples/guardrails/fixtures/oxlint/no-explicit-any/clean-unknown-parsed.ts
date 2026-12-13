export function readPort(input: unknown): number {
  if (typeof input === "object" && input !== null && "port" in input && typeof input.port === "number") return input.port;
  throw new Error("port is missing");
}
