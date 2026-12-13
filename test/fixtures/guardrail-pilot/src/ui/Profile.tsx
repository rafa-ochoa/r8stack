import { useEffect, useState } from 'react';
import { loadProfile } from '../api/profile';
import { formatDate } from '../lib/date';

export function Profile({ id, joined }: { id: string; joined: Date }) {
  const [profile, setProfile] = useState<unknown>(null);
  // An effect that loads data and ignores late results is valid.
  useEffect(() => {
    let active = true;
    loadProfile(id).then(rows => { if (active) setProfile(rows[0]); });
    return () => { active = false; };
  }, [id]);
  return <p>{String(profile)} · {formatDate(joined)}</p>;
}
