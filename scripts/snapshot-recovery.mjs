// Recovery uses the current wall clock, never a fabricated historical slot.
export function collectionPlan(timestamp, timestamps, {finalSnapshot=false, force=false}={}) {
  const time = value => Date.parse(value.replace(' ', 'T') + '+09:00');
  const now = time(timestamp);
  if (!Number.isFinite(now)) throw Error('Invalid collection timestamp');
  const previous = timestamps.map(r=>String(r[0]??'')).filter(t=>/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(t)&&t<=timestamp).sort().at(-1);
  const ageMinutes = previous ? (now-time(previous))/60000 : null;
  const regular = Number(timestamp.slice(14,16)) % 30 < 5;
  const recovery = !finalSnapshot && !force && !regular && (ageMinutes===null || ageMinutes>=35);
  return {full:finalSnapshot||force||regular||recovery,recovery,previous:previous??null,ageMinutes};
}
