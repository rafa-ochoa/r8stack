export function withoutSecret(input: { secret: string; name: string }) {
  const { secret: _secret, ...rest } = input;
  return rest;
}
