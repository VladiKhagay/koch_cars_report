import { useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { cached } from './lookupCache';
import { supabase } from './supabase';
import type { StaffMember } from './types';

/**
 * Everyone on staff, every site, deactivated included, via `list_staff()` (0019):
 * workers can't read `users` but need colleagues' names.
 *
 * Shared through the lookup cache (per user, cleared on sign-out); a failed
 * read is not cached, so the next screen tries again.
 */
async function loadStaff(): Promise<StaffMember[] | null> {
  const { data, error } = await supabase.rpc('list_staff');
  return error ? null : ((data ?? []) as StaffMember[]);
}

export function useStaff(enabled = true): StaffMember[] {
  const userId = useAuth().appUser?.id;
  const [staff, setStaff] = useState<StaffMember[]>([]);
  useEffect(() => {
    if (!enabled || !userId) return;
    let live = true;
    void cached(userId, 'staff', loadStaff).then((list) => live && setStaff(list ?? []));
    return () => {
      live = false;
    };
  }, [enabled, userId]);
  return staff;
}

/** Names for a list of ids, in order, skipping anyone unknown. */
export function staffNames(staff: StaffMember[], ids: string[]): string[] {
  return ids.map((id) => staff.find((s) => s.id === id)?.name).filter((n): n is string => Boolean(n));
}
