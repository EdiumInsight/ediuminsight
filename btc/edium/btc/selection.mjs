// Champion/challenger: welke strategie het officiële weekportfolio handelt.
// Wisselen alleen op maandag bij de weekreset, op basis van schaduwresultaten (na kosten).
import { combineWeeks } from './metrics.mjs';
import { config as base } from './config.mjs';

const lastN = (list, n) => list.slice(Math.max(0, list.length - n));

export function selectChampion(state, cfg = base) {
  const s = cfg.selection, current = state.champion;
  const bench = lastN(state.weeks.benchmark ?? [], s.windowWeeks);
  const benchStats = combineWeeks(bench);
  const statsFor = id => combineWeeks(lastN(state.weeks[id] ?? [], s.windowWeeks));
  const cur = current && current !== 'none' ? statsFor(current) : null;
  const log = [];

  // Degradatie: champion 4 weken op rij slechter dan kopen-en-houden, of 2 weken op rij weeklimiet.
  let degraded = false;
  if (cur) {
    const recent = lastN(state.weeks[current] ?? [], s.degradeWeeks), rb = lastN(state.weeks.benchmark ?? [], s.degradeWeeks);
    if (recent.length === s.degradeWeeks && rb.length === s.degradeWeeks && recent.every((w, i) => w.pnl < rb[i].pnl)) {
      degraded = true; log.push(`${current}: ${s.degradeWeeks} weken op rij onder kopen-en-houden`);
    }
    const two = lastN(state.weeks[current] ?? [], 2);
    if (two.length === 2 && two.every(w => w.weekLocked)) { degraded = true; log.push(`${current}: twee weken op rij weekverlieslimiet`); }
  }

  const candidates = [];
  for (const id of Object.keys(cfg.strategies ?? {}).length ? Object.keys(cfg.strategies) : state.strategies) {
    if (id === current) continue;
    if ((cfg.excludedFromChampion ?? []).includes(id)) { log.push(`${id}: uitgesloten (zie BTC-OPT-02)`); continue; }
    const weeks = state.weeks[id] ?? [];
    const st = statsFor(id), why = [];
    if (weeks.length < s.minShadowWeeks) why.push(`pas ${weeks.length} schaduwweken (min. ${s.minShadowWeeks})`);
    if (st.trades < s.minTrades) why.push(`${st.trades} trades (min. ${s.minTrades})`);
    if (!(st.profitFactor >= s.minProfitFactor)) why.push(`profit factor ${fmt(st.profitFactor)} (min. ${s.minProfitFactor})`);
    if (cur && !(st.sortino != null && (cur.sortino == null || st.sortino > cur.sortino))) why.push(`Sortino ${fmt(st.sortino)} niet hoger dan champion ${fmt(cur.sortino)}`);
    if (cur && cur.maxDdEur > 0 && st.maxDdEur > s.maxDrawdownRatio * cur.maxDdEur) why.push('drawdown te hoog t.o.v. champion');
    if (!(st.pnl > benchStats.pnl)) why.push('niet beter dan kopen-en-houden');
    if (benchStats.sortino != null && !(st.sortino != null && st.sortino > benchStats.sortino)) why.push('risicogecorrigeerd niet beter dan kopen-en-houden');
    if (why.length) log.push(`${id}: afgewezen (${why.join('; ')})`);
    else candidates.push({ id, st });
  }
  candidates.sort((a, b) => b.st.sortino - a.st.sortino);
  if (candidates.length) {
    log.push(`${candidates[0].id}: voldoet aan wisselregel, wordt champion`);
    return { champion: candidates[0].id, changed: candidates[0].id !== current, log };
  }
  if (degraded) return { champion: 'none', changed: current !== 'none', log: [...log, 'geen geschikte opvolger: geen handel'] };
  return { champion: current, changed: false, log: [...log, `champion blijft ${current}`] };
}

const fmt = v => (v == null || !Number.isFinite(v) ? 'n.b.' : v.toFixed(2));
