// guardrail-allow ui-imports-db: one-off admin export, owner approved until the export API exists
import { query } from '../db/client';

export async function exportAll() {
  return query('select * from profiles');
}
