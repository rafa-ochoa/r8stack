// Never accept any here: the caller passes a parsed row.
export function total(rows: readonly { amount: number }[]): number {
  return rows.reduce((sum, row) => sum + row.amount, 0);
}
