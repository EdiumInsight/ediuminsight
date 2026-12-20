// Periodegrenzen in Europe/Amsterdam (met zomertijd), teruggegeven als UTC-milliseconden.
const TZ = 'Europe/Amsterdam';
const fmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short',
});
const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

export function localParts(ts) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ts)).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, min: +p.minute, s: +p.second, wd: WD[p.weekday] };
}

function offset(ts) {
  const p = localParts(ts);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(ts / 1000) * 1000;
}

// Lokale wandkloktijd -> UTC ms (twee iteraties vangen de DST-overgang op).
export function fromLocal(y, m, d, h = 0, min = 0) {
  const naive = Date.UTC(y, m - 1, d, h, min);
  let ts = naive - offset(naive);
  ts = naive - offset(ts);
  return ts;
}

export function dayStart(ts) {
  const p = localParts(ts);
  return fromLocal(p.y, p.m, p.d);
}

export function weekStart(ts) {
  const p = localParts(ts);
  const monday = new Date(Date.UTC(p.y, p.m - 1, p.d - p.wd));
  return fromLocal(monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate());
}

export function nextWeekStart(ts) {
  const p = localParts(weekStart(ts));
  const next = new Date(Date.UTC(p.y, p.m - 1, p.d + 7));
  return fromLocal(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

export function monthStart(ts) {
  const p = localParts(ts);
  return fromLocal(p.y, p.m, 1);
}

export function localDate(ts) {
  const p = localParts(ts);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

export function localStamp(ts) {
  const p = localParts(ts);
  return `${localDate(ts)} ${String(p.h).padStart(2, '0')}:${String(p.min).padStart(2, '0')}`;
}
