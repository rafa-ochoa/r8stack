export function query(sql: string): Promise<unknown[]> {
  return Promise.resolve([sql]);
}
