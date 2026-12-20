// Dag-, week- en maandrapporten (JSON + Nederlandse Markdown) voor dashboard en evaluatietaken.
// Alle bedragen na kosten. Ontbrekende gegevens worden null, nooit 0.
import { curveStats, tradeStats, combineWeeks } from './metrics.mjs';
import { dayStart, localDate, localStamp, monthStart, nextWeekStart, weekStart } from './time.mjs';
import { NAMES, VERSIONS } from './strategies.mjs';

const r2 = v => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const pct = v => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1e4) / 100);

// Huidige week van een boek in archiefvorm, zodat oude en lopende weken gelijk te behandelen zijn.
function liveWeek(b) {
  const cs = curveStats(b.curve, b.startEq);
  return { weekStart: b.weekStart, weekEnd: b.nextWeek, strategy: b.strategy, partial: b.partial, startEq: b.startEq,
    endEq: cs.endEq, pnl: cs.pnl, pct: cs.pct, maxDdEur: cs.maxDdEur, maxDdPct: cs.maxDdPct, sortino: cs.sortino,
    dailyReturns: cs.dailyReturns, trades: b.trades, curve: b.curve, weekLocked: b.weekLocked, live: true };
}

function weeksOf(S, key) {
  const book = key === 'official' || key === 'benchmark' ? S.books?.[key] : S.books?.[key];
  return [...(S.weeks[key] ?? []), ...(book ? [liveWeek(book)] : [])];
}

function dayWindow(S, key, from, to) {
  const weeks = weeksOf(S, key).filter(w => w.weekStart < to && w.weekEnd > from);
  if (!weeks.length) return null;
  const w = weeks[weeks.length - 1];
  const points = w.curve ?? [];
  const before = points.filter(([t]) => t <= from), inside = points.filter(([t]) => t > from && t <= to);
  if (!inside.length) return null;
  const start = before.length ? before[before.length - 1][1] : w.startEq;
  const trades = weeks.flatMap(x => x.trades ?? []).filter(t => t.exitT >= from && t.exitT < to);
  const cs = curveStats(inside, start);
  return { start, end: cs.endEq, pnl: cs.pnl, pct: cs.pct, maxDdPct: cs.maxDdPct, trades, weekStart: w.weekStart };
}

export function periodBounds(type, at) {
  if (type === 'day') { const from = dayStart(at - 1); return { from, to: dayStart(from + 36 * 3600e3), label: localDate(from) }; }
  if (type === 'week') { const from = weekStart(at - 1); return { from, to: nextWeekStart(from), label: 'week van ' + localDate(from) }; }
  const from = monthStart(at - 1);
  return { from, to: monthStart(from + 32 * 86400e3), label: localDate(from).slice(0, 7) };
}

export function buildReport(S, type, at = Date.now(), extra = {}) {
  const { from, to, label } = periodBounds(type, at);
  const pick = key => {
    if (type === 'day') return dayWindow(S, key, from, to);
    const weeks = weeksOf(S, key).filter(w => w.weekStart >= from && w.weekStart < to);
    if (!weeks.length) return null;
    const c = combineWeeks(weeks);
    return { start: weeks.length * weeks[0].startEq, end: weeks.length * weeks[0].startEq + c.pnl, pnl: c.pnl,
      pct: weeks.reduce((a, w) => a + w.pct, 0) / weeks.length, maxDdPct: Math.max(...weeks.map(w => w.maxDdPct ?? 0)),
      trades: weeks.flatMap(w => w.trades ?? []), weeks: weeks.length, perWeek: weeks.map(w => ({ week: localDate(w.weekStart), pnl: r2(w.pnl), pct: pct(w.pct), strategy: w.strategy, partial: !!w.partial })) };
  };
  const off = pick('official'), bh = pick('benchmark');
  const ts = off ? tradeStats(off.trades) : null;
  const book = S.books?.official;
  const violations = (off?.trades ?? []).filter(t => !(t.stop > 0 && t.target > 0)).map(t => t.id);
  const shadow = S.strategies.map(id => {
    const x = pick(id), st = x ? tradeStats(x.trades) : null;
    return { id, naam: NAMES[id], versie: VERSIONS[id], pnl_eur: r2(x?.pnl), pnl_pct: pct(x?.pct), trades: st?.trades ?? null, profit_factor: r2(st?.profitFactor) };
  });
  const incidents = S.notes.filter(n => n.t >= from && n.t < to && /DATAGAT|FOUT|ERROR|GESTOPT|STOP/.test(n.text)).map(n => ({ t: localStamp(n.t), text: n.text }));
  const riskEvents = [];
  if (book?.dayLocked) riskEvents.push('Dagverlieslimiet bereikt');
  if (book?.weekLocked) riskEvents.push('Weekverlieslimiet bereikt');
  if (book?.pauseUntil > at) riskEvents.push('Pauze na verliesreeks tot ' + localStamp(book.pauseUntil));
  const realized = ts?.realized ?? null;
  const json = {
    generatedAt: new Date(at).toISOString(), module: 'edium-btc', version: S.version,
    btc: {
      mode: S.mode, product: S.product, market: extra.market ?? 'spot',
      period: { type, label, from: new Date(from).toISOString(), to: new Date(to).toISOString(), tz: 'Europe/Amsterdam', weeks: off?.weeks },
      portfolio: off ? { start_eur: r2(off.start), end_eur: r2(off.end), pnl_eur: r2(off.pnl), pnl_pct: pct(off.pnl / off.start),
        realized_eur: r2(realized), unrealized_eur: r2(off.pnl - (realized ?? 0)), fees_eur: r2(ts.fees), slippage_eur: r2(ts.slippage),
        max_dd_pct: pct(off.maxDdPct), per_week: off.perWeek } : null,
      benchmark_buy_hold: bh ? { pnl_eur: r2(bh.pnl), pnl_pct: pct(bh.pnl / bh.start) } : null,
      vs_benchmark_eur: off && bh ? r2(off.pnl - bh.pnl) : null,
      trades: ts ? { count: ts.trades, wins: ts.wins, win_rate: pct(ts.winRate), profit_factor: r2(ts.profitFactor),
        expectancy_eur: r2(ts.expectancy), avg_r: r2(ts.avgR), avg_win_eur: r2(ts.avgWin), avg_loss_eur: r2(ts.avgLoss) } : null,
      trade_list: (off?.trades ?? []).map(t => ({ id: t.id, strategie: t.strategy, versie: t.version, richting: t.side, hefboom: r2(t.leverage ?? 1), funding_eur: r2(t.funding ?? 0), instap: localStamp(t.entryT), instap_prijs: r2(t.entry),
        hoeveelheid: t.qty, sl: r2(t.stop), tp: r2(t.target), uitstap: localStamp(t.exitT), uitstap_prijs: r2(t.exit), reden: t.why,
        kosten_eur: r2(t.fees), netto_eur: r2(t.net), r: r2(t.r) })),
      sl_tp_check: { all_have_sl_tp: violations.length === 0, violations },
      strategy: { champion: S.champion, version: VERSIONS[S.champion] ?? null, last_change: S.championLog?.[0] ?? null },
      shadow,
      open_position: book?.position ? { richting: (book.position.d ?? 1) < 0 ? 'short' : 'long', instap: r2(book.position.entry), sl: r2(book.position.stop), tp: r2(book.position.target), hoeveelheid: book.position.qty, sinds: localStamp(book.position.entryT) } : null,
      last_decision: book?.lastDecision ? { ...book.lastDecision, t: localStamp(book.lastDecision.t) } : null,
      refused_signals: book?.refused?.filter(x => x.t >= from && x.t < to).length ?? null,
      risk_events: riskEvents, incidents, data_gaps_total: S.gaps, halted: S.halted,
      ...extra,
    },
  };
  return { json, markdown: markdown(json.btc) };
}

const e = v => (v == null ? 'onbekend' : `€ ${v.toFixed(2)}`);
const p = v => (v == null ? 'onbekend' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`);

function markdown(b) {
  const L = [];
  L.push(`# Edium Insight BTC-rapport (${b.mode.toUpperCase()}) – ${b.period.label}`, '');
  const warn = [];
  if (!b.sl_tp_check.all_have_sl_tp) warn.push(`Trades zonder SL/TP: ${b.sl_tp_check.violations.join(', ')}`);
  if (b.risk_events.length) warn.push(...b.risk_events);
  if (b.incidents.length) warn.push(`${b.incidents.length} storing(en) of datagat(en)`);
  if (b.halted) warn.push('Kill switch actief');
  L.push(warn.length ? `**Afwijkingen:** ${warn.join('; ')}` : '**Afwijkingen:** geen', '');
  if (b.portfolio) {
    L.push('| Kengetal | Waarde |', '| --- | --- |',
      `| Begin / eind | ${e(b.portfolio.start_eur)} / ${e(b.portfolio.end_eur)} |`,
      `| Resultaat | ${e(b.portfolio.pnl_eur)} (${p(b.portfolio.pnl_pct)}) |`,
      `| Gerealiseerd / open | ${e(b.portfolio.realized_eur)} / ${e(b.portfolio.unrealized_eur)} |`,
      `| Kopen-en-houden | ${b.benchmark_buy_hold ? `${e(b.benchmark_buy_hold.pnl_eur)} (${p(b.benchmark_buy_hold.pnl_pct)})` : 'onbekend'} |`,
      `| Verschil met kopen-en-houden | ${e(b.vs_benchmark_eur)} |`,
      `| Kosten + slippage | ${e(b.portfolio.fees_eur)} + ${e(b.portfolio.slippage_eur)} |`,
      `| Max. drawdown | ${b.portfolio.max_dd_pct == null ? 'onbekend' : b.portfolio.max_dd_pct.toFixed(2) + '%'} |`,
      `| Trades / winst | ${b.trades.count} / ${b.trades.wins} |`,
      `| Profit factor | ${b.trades.profit_factor ?? 'n.b.'} |`,
      `| Expectancy per trade | ${e(b.trades.expectancy_eur)} |`, '');
  } else L.push('Geen gegevens voor deze periode (module draaide niet of nog geen candles).', '');
  L.push(`**Strategie:** ${b.strategy.champion} ${b.strategy.version ?? ''}. **Laatste beslissing:** ${b.last_decision ? `${b.last_decision.action} – ${b.last_decision.reason} (${b.last_decision.t})` : 'onbekend'}`, '');
  if (b.open_position) L.push(`**Open positie:** instap ${e(b.open_position.instap)}, SL ${e(b.open_position.sl)}, TP ${e(b.open_position.tp)}, sinds ${b.open_position.sinds}`, '');
  L.push('**Schaduwboeken (elk € 1000/week):**', '', '| Strategie | Resultaat | Trades | Profit factor |', '| --- | --- | --- | --- |');
  for (const s of b.shadow) L.push(`| ${s.naam} ${s.versie} | ${e(s.pnl_eur)} (${p(s.pnl_pct)}) | ${s.trades ?? 'onbekend'} | ${s.profit_factor ?? 'n.b.'} |`);
  L.push('');
  if (b.trade_list.length) {
    L.push('**Trades:**', '', '| Richting | Instap | Prijs | SL | TP | Uitstap | Prijs | Reden | Netto | R |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const t of b.trade_list) L.push(`| ${t.richting} | ${t.instap} | ${t.instap_prijs} | ${t.sl} | ${t.tp} | ${t.uitstap} | ${t.uitstap_prijs} | ${t.reden} | ${e(t.netto_eur)} | ${t.r ?? ''} |`);
    L.push('');
  }
  L.push('Paper trading op live Coinbase-candles. Resultaten na gesimuleerde kosten (maker 0,25%, taker 0,50%, plus spread en slippage). Geen garantie voor live-resultaten.');
  return L.join('\n');
}
