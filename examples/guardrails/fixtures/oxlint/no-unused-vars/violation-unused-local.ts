export function price(amount: number): number {
  const rounded = Math.round(amount);
  return amount * 1.21;
}
