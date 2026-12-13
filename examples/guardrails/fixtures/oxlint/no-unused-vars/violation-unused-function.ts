function legacyFormat(value: number): string {
  return value.toFixed(2);
}
export const format = (value: number): string => value.toFixed(1);
