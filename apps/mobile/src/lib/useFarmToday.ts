import { sessionFor } from '../production/calc';
import { useAuth } from '../state/auth';
import { farmDateOf } from './dates';

/**
 * Today and the current milking in the farm's time zone (Profile and settings). Every screen takes
 * "today" from here, so a phone set to another time zone never puts records on the wrong day.
 */
export function useFarmToday() {
  const timeZone = useAuth().account?.time_zone ?? 'Africa/Lusaka';
  const now = new Date();
  return { today: farmDateOf(now.toISOString(), timeZone), session: sessionFor(now, timeZone), timeZone };
}
