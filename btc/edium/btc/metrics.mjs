// Kengetallen. Alle bedragen in EUR, na kosten. Onberekenbare waarden worden null (niet 0).
import { localDate } from './time.mjs';

export function tradeStats(trades) {
  const n = trades.length, wins = trades.filter(t => t.net > 0), losses = trades.filter(t => t.net <= 0);
  const gw = wins.reduce((a, t) => a + t.net, 0), gl = -losses.reduce((a, t) => a + t.net, 0);
  const avgWin = wins.length ? gw / wins.length : null, avgLoss = losses.length ? gl / losses.length : null;
  return {
    trades: n, wins: wins.length, winRate: n ? wins.length / n : null,
    grossWin: gw, grossLoss: gl, profitFactor: gl > 0 ? gw / gl : (gw > 0 ? null : null),
    avgWin, avgLoss, payoff: avgWin != null && avgLoss ? avgWin / avgLoss : null,
    expectancy: n ? (gw - gl) / n : null,
    avgR: n ? trades.reduce((a, t) => a + (t.r ?? 0), 0) / n : null,
    fees: trades.reduce((a, t) => a + t.fees, 0),
    slippage: trades.reduce((a, t) => a + (t.slippage ?? 0), 0),
    realized: gw - gl,
  };
}

// points: [[t, equity], ...] oplopend. startEq: beginwaarde van de periode.
export function curveStats(points, startEq) {
  if (!points.length) return { endEq: startEq, pnl: 0, pct: 0, maxDdEur: 0, maxDdPct: 0, sharpe: null, sortino: null, days: 0 };
  let peak = startEq, ddE = 0, ddP = 0;
  for (const [, v] of points) {
    peak = Math.max(peak, v);
    ddE = Math.max(ddE, peak - v);
    ddP = Math.max(ddP, peak > 0 ? (peak - v) / peak : 0);
  }
  const endEq = points[points.length - 1][1];
  // Dagrendementen op slot van elke Amsterdamse dag
  const closes = new Map();
  for (const [t, v] of points) closes.set(localDate(t - 1), v);
  const vals = [startEq, ...closes.values()], rets = [];
  for (let i = 1; i < vals.length; i++) rets.push(vals[i] / vals[i - 1] - 1);
  const mean = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
  const sd = rets.length > 1 ? Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1)) : 0;
  const down = rets.filter(r => r < 0), dsd = rets.length > 1 ? Math.sqrt(down.reduce((a, b) => a + b * b, 0) / rets.length) : 0;
  return {
    endEq, pnl: endEq - startEq, pct: startEq ? (endEq / startEq - 1) : 0,
    maxDdEur: ddE, maxDdPct: ddP,
    sharpe: rets.length >= 5 && sd > 0 ? (mean / sd) * Math.sqrt(365) : null,
    sortino: rets.length >= 5 && dsd > 0 ? (mean / dsd) * Math.sqrt(365) : null,
    days: rets.length, dailyReturns: rets,
  };
}

// Samenvoegen van weekarchieven tot één doorlopende reeks (som van weekresultaten).
export function combineWeeks(weeks) {
  const all = weeks.flatMap(w => w.trades ?? []);
  const pnl = weeks.reduce((a, w) => a + w.pnl, 0);
  let eq = 0, peak = 0, dd = 0;
  for (const w of weeks) { eq += w.pnl; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  const daily = weeks.flatMap(w => w.dailyReturns ?? []);
  const mean = daily.length ? daily.reduce((a, b) => a + b, 0) / daily.length : 0;
  const dsd = daily.length > 1 ? Math.sqrt(daily.filter(r => r < 0).reduce((a, b) => a + b * b, 0) / daily.length) : 0;
  return {
    weeks: weeks.length, pnl, maxDdEur: dd,
    avgWeekPct: weeks.length ? weeks.reduce((a, w) => a + w.pct, 0) / weeks.length : null,
    sortino: daily.length >= 10 && dsd > 0 ? (mean / dsd) * Math.sqrt(365) : null,
    ...tradeStats(all),
  };
}
