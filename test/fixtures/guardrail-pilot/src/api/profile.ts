import { query } from '../db/client';

export function loadProfile(id: string) {
  return query(`select * from profiles where id = '${id}'`);
}
