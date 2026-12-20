// Candle-hulpmiddelen. Candle = {t (open-tijd UTC ms), o, h, l, c, v}.

export function validCandle(x) {
  return x && Number.isFinite(x.t) && [x.o, x.h, x.l, x.c].every(v => Number.isFinite(v) && v > 0)
    && x.h >= Math.max(x.o, x.c) && x.l <= Math.min(x.o, x.c) && Number.isFinite(x.v) && x.v >= 0;
}

// Sorteren, ontdubbelen (laatste wint) en ongeldige candles verwijderen.
export function normalize(list) {
  const m = new Map();
  for (const x of list) if (validCandle(x)) m.set(x.t, x);
  return [...m.values()].sort((a, b) => a.t - b.t);
}

export function closedOnly(list, span, now) {
  return list.filter(x => x.t + span <= now);
}

// Aggregeer naar een grotere span, uitgelijnd op UTC. Alleen volledige buckets.
export function aggregate(list, fromSpan, toSpan) {
  const per = toSpan / fromSpan, out = [];
  let cur = null, n = 0;
  for (const x of list) {
    const t = Math.floor(x.t / toSpan) * toSpan;
    if (!cur || cur.t !== t) {
      if (cur && n === per) out.push(cur);
      cur = { t, o: x.o, h: x.h, l: x.l, c: x.c, v: x.v }; n = 1;
      continue;
    }
    cur.h = Math.max(cur.h, x.h); cur.l = Math.min(cur.l, x.l); cur.c = x.c; cur.v += x.v; n++;
  }
  if (cur && n === per) out.push(cur);
  return out;
}

// Gaten (ontbrekende candles) tellen.
export function gaps(list, span) {
  let g = 0;
  for (let i = 1; i < list.length; i++) g += Math.max(0, Math.round((list[i].t - list[i - 1].t) / span) - 1);
  return g;
}

// Binaire zoektocht: index van de laatste candle met sluitingstijd <= t (open + span <= t).
export function lastClosedIndex(list, span, t) {
  let lo = 0, hi = list.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t + span <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}
