// Paper-engine: verwerkt gesloten 15m-candles in volgorde (deterministisch, onafhankelijk van
// hoe vaak of hoe laat hij draait). Beslissingen op elk uurslot (h1), uitvoering op 15m-candles.
//
// Boeken:  official  = officieel weekportfolio (€1000/week), handelt met de champion-strategie
//          trend|donchian|meanrev|squeeze = schaduwboeken, elk €1000/week, vaste strategie
//          benchmark = kopen-en-houden (maandag kopen, zondag verkopen)
// Fills:   market -> open volgende candle + halve spread + slippage, taker-fee
//          limit  -> alleen als de koers DOOR de limiet handelt, maker-fee, vervalt na 2 candles
//          stop   -> bij raken: min(open, stop) - slippage, taker-fee (koersgat telt mee)
//          target -> alleen bij handel DOOR het doel, maker-fee
//          SL en TP in dezelfde candle -> SL (conservatief)
import { config as base } from './config.mjs';
import { closedOnly, normalize } from './candles.mjs';
import { costModel, checkSignal } from './risk.mjs';
import { STRATEGIES, contextAt, evaluate, prepare } from './strategies.mjs';
import { curveStats, tradeStats } from './metrics.mjs';
import { selectChampion } from './selection.mjs';
import { dayStart, localStamp, nextWeekStart, weekStart } from './time.mjs';

const M15 = base.bar.m15, H1 = base.bar.h1;

function newBook(id, kind, strategy, wStart, cfg, partial = false) {
  return { id, kind, strategy, weekStart: wStart, nextWeek: nextWeekStart(wStart), partial,
    startEq: cfg.weekCapital, cash: cfg.weekCapital, qty: 0, position: null, pending: null,
    trades: [], curve: [], dayStart: null, dayStartEq: cfg.weekCapital, dayLocked: false, weekLocked: false,
    lossStreak: 0, pauseUntil: 0, lastDecision: null, bars: 0, barsInMarket: 0, refused: [] };
}

export function newEngine(cfg = base, strategies = STRATEGIES) {
  return { v: 1, version: cfg.version, product: cfg.product, mode: cfg.mode, lastT: null, lastClose: null,
    strategies: [...strategies], champion: cfg.initialChampion,
    championLog: [], books: null, weeks: { official: [], benchmark: [], ...Object.fromEntries(strategies.map(s => [s, []])) },
    notes: [], gaps: 0, startedAt: null, halted: null };
}

// Kill switch: sluit alle paper-posities tegen de laatste slotkoers en blokkeert nieuwe instappen.
export function halt(S, t, reason = 'Kill switch', cfg = base) {
  if (!S.books) { S.halted = { t, reason }; return []; }
  const closed = [];
  for (const b of Object.values(S.books)) {
    b.pending = null;
    if (b.kind !== 'benchmark' && b.position) closed.push(closePosition(b, t, S.lastClose, reason, 'market', cfg));
  }
  S.halted = { t, reason };
  note(S, t, `GESTOPT: ${reason}. ${closed.length} positie(s) gesloten; nieuwe instappen geblokkeerd`);
  return closed;
}

export function resume(S, t) {
  if (!S.halted) return;
  note(S, t, `HERVAT na stop van ${new Date(S.halted.t).toISOString()}`);
  S.halted = null;
}

function note(S, t, text) {
  S.notes.unshift({ t, text });
  if (S.notes.length > 200) S.notes.pop();
}

function openBooks(S, wStart, cfg, partial) {
  S.books = {
    official: newBook('official', 'official', S.champion, wStart, cfg, partial),
    benchmark: newBook('benchmark', 'benchmark', 'koop-en-houd', wStart, cfg, partial),
    ...Object.fromEntries(S.strategies.map(s => [s, newBook(s, 'shadow', s, wStart, cfg, partial)])),
  };
}

const isFut = (b, cfg) => cfg.market === 'futures' && b.kind !== 'benchmark';

// Liquidatiewaarde van het boek. Spot: BTC tegen bied min uitstapkosten. Futures: marge + open resultaat min uitstapkosten.
function equity(b, price, k, cfg) {
  if (!isFut(b, cfg)) return b.cash + b.qty * price * (1 - cfg.fees.taker - k.slip);
  const p = b.position;
  if (!p) return b.cash;
  return b.cash + p.d * p.qty * (price - p.entry) - p.qty * price * (cfg.fees.taker + k.slip);
}

function closePosition(b, t, price, why, kind, cfg) {
  const k = costModel(cfg), p = b.position, d = p.d ?? 1;
  const fill = kind === 'target' ? price : price * (1 - d * k.slip);
  const feeRate = kind === 'target' ? cfg.fees.maker : cfg.fees.taker;
  const fee = fill * p.qty * feeRate;
  let net;
  if (isFut(b, cfg)) {
    const pnl = d * p.qty * (fill - p.entry);
    b.cash += pnl - fee;
    net = pnl - fee - p.feeIn - (p.funding ?? 0);
  } else {
    const proceeds = fill * p.qty;
    b.cash += proceeds - fee;
    net = proceeds - fee - (p.entry * p.qty + p.feeIn);
  }
  b.qty = 0;
  const slippage = p.slipIn + (kind === 'target' ? 0 : d * (price - fill) * p.qty);
  const trade = { id: `${b.id}-${p.entryT}`, book: b.id, strategy: p.strategy, version: p.version, side: d > 0 ? 'long' : 'short', type: p.type,
    entryT: p.entryT, entry: p.entry, qty: p.qty, stop: p.stop0, finalStop: p.stop, target: p.target,
    riskEur: p.riskEur, exitT: t, exit: fill, why, fees: p.feeIn + fee, funding: p.funding ?? 0, slippage, net,
    r: p.riskEur > 0 ? net / p.riskEur : null, leverage: p.leverage ?? 1, regime: p.regime, reason: p.reason };
  b.trades.push(trade);
  b.position = null;
  if (net < 0) {
    b.lossStreak++;
    if (b.lossStreak >= cfg.risk.lossStreak) { b.pauseUntil = t + cfg.risk.streakPauseMs; b.lossStreak = 0; }
  } else b.lossStreak = 0;
  return trade;
}

function openPosition(b, t, fillPrice, order, type, cfg) {
  const k = costModel(cfg), d = order.side === 'short' ? -1 : 1;
  const price = type === 'market' ? fillPrice * (1 + d * k.slip) : fillPrice;
  const feeRate = type === 'market' ? cfg.fees.taker : cfg.fees.maker;
  let qty = order.qty;
  const maxQty = isFut(b, cfg) ? cfg.futures.maxLeverage * b.cash / price : b.cash / (price * (1 + feeRate));
  if (qty > maxQty) qty = Math.floor(maxQty / cfg.baseIncrement + 1e-9) * cfg.baseIncrement;
  if (!(qty >= cfg.baseMinSize - 1e-12)) return null;
  const fee = price * qty * feeRate;
  if (isFut(b, cfg)) b.cash -= fee; else b.cash -= price * qty + fee;
  b.qty = qty;
  b.position = { strategy: order.strategy, version: order.version, type, d, entryT: t, entry: price, qty,
    stop: order.stop, stop0: order.stop, target: order.target, until: t + order.timeStopMs, feeIn: fee, funding: 0,
    slipIn: type === 'market' ? d * (price - fillPrice) * qty : 0, riskEur: order.riskEur, regime: order.regime,
    leverage: isFut(b, cfg) ? (price * qty) / b.cash : 1, reason: order.reason, beMoved: false };
  return b.position;
}

// Exits binnen één candle (na eventuele instap aan het begin van de candle). Werkt voor long en short.
function checkExits(b, bar, cfg, allowTarget = true) {
  const p = b.position;
  if (!p) return null;
  const d = p.d ?? 1, locked = d * (p.stop - p.entry) >= 0;
  const gapStop = d > 0 ? bar.o <= p.stop : bar.o >= p.stop;
  const gapTarget = d > 0 ? bar.o > p.target : bar.o < p.target;
  if (gapStop) return closePosition(b, bar.t, bar.o, locked ? 'Stop (koersgat, winst vastgezet)' : 'Stop-loss (koersgat)', 'stop', cfg);
  if (allowTarget && gapTarget) return closePosition(b, bar.t, p.target, 'Take-profit (koersgat)', 'target', cfg);
  const hitSL = d > 0 ? bar.l <= p.stop : bar.h >= p.stop;
  const hitTP = allowTarget && (d > 0 ? bar.h > p.target : bar.l < p.target);
  if (hitSL) return closePosition(b, bar.t, p.stop, locked ? 'Stop (winst vastgezet)' : 'Stop-loss', 'stop', cfg);
  if (hitTP) return closePosition(b, bar.t, p.target, 'Take-profit', 'target', cfg);
  return null;
}

// Futures: liquidatie als de marge onder de onderhoudsmarge zakt (ongunstigste koers van de candle).
function checkLiquidation(b, bar, cfg) {
  const p = b.position;
  if (!p || !isFut(b, cfg)) return null;
  const worst = p.d > 0 ? bar.l : bar.h;
  const margin = b.cash + p.d * p.qty * (worst - p.entry);
  if (margin < cfg.futures.maintenance * p.qty * worst) return closePosition(b, bar.t, worst, 'LIQUIDATIE', 'stop', cfg);
  return null;
}

function stepBook(b, bar, cfg) {
  const events = [];
  // Dagwissel (Amsterdam)
  const ds = dayStart(bar.t);
  if (b.dayStart !== ds) { b.dayStart = ds; b.dayStartEq = b.curve.length ? b.curve[b.curve.length - 1][1] : b.startEq; b.dayLocked = false; }

  if (b.kind === 'benchmark') {
    if (!b.qty && !b.boughtOnce) {
      const k = costModel(cfg), price = bar.o * (1 + k.slip);
      const qty = Math.floor(b.cash / (price * (1 + cfg.fees.taker)) / 1e-8) * 1e-8;
      b.cash -= price * qty * (1 + cfg.fees.taker); b.qty = qty; b.boughtOnce = true; b.entry = price;
    }
  } else {
    // 0. Funding (futures): elk heel uur over de positiewaarde
    if (b.position && isFut(b, cfg) && bar.t % H1 === 0) {
      const f = b.position.qty * bar.o * cfg.futures.fundingPerHour;
      b.cash -= f; b.position.funding += f;
    }
    // 1. Tijdstop
    if (b.position && bar.t >= b.position.until) events.push(closePosition(b, bar.t, bar.o, 'Tijdstop', 'market', cfg));
    // 2. Openstaande order
    if (b.pending) {
      const o = b.pending, d = o.side === 'short' ? -1 : 1;
      if (o.type === 'market') {
        b.pending = null;
        if (openPosition(b, bar.t, bar.o, o, 'market', cfg)) {
          const e = checkExits(b, bar, cfg, true); if (e) events.push(e);
        }
      } else if (bar.t >= o.validUntil) {
        b.pending = null; b.lastDecision = { t: bar.t, action: 'VERVALLEN', reason: 'Limietorder niet gevuld binnen geldigheid' };
      } else if (d > 0 ? (bar.o < o.price || bar.l < o.price) : (bar.o > o.price || bar.h > o.price)) {
        b.pending = null;
        const fill = d > 0 ? Math.min(bar.o, o.price) : Math.max(bar.o, o.price);
        if (openPosition(b, bar.t, fill, o, 'limit', cfg)) {
          // Na een fill midden in de candle is de volgorde onbekend: alleen stop controleren.
          const e = checkExits(b, bar, cfg, false); if (e) events.push(e);
        }
      }
    } else if (b.position) {
      const e = checkExits(b, bar, cfg, true); if (e) events.push(e);
    }
    { const e = checkLiquidation(b, bar, cfg); if (e) events.push(e); }
    // 3. Stop alleen verstrakken: break-even + kosten na +1R
    const p = b.position;
    if (p && !p.beMoved) {
      const d = p.d ?? 1, oneR = d * (p.entry - p.stop0);
      const reached = d > 0 ? bar.h >= p.entry + cfg.risk.breakEvenAtR * oneR : bar.l <= p.entry - cfg.risk.breakEvenAtR * oneR;
      if (reached) {
        const k = costModel(cfg);
        // Break-even inclusief de WERKELIJKE instapkosten (taker bij markt, maker bij limiet) en de stop-uitstapkosten.
        const inRate = p.feeIn / (p.entry * p.qty);
        const raw = d > 0 ? p.entry * (1 + inRate) / (1 - k.exitStop) : p.entry * (1 - inRate) / (1 + k.exitStop);
        const be = (d > 0 ? Math.ceil : Math.floor)(raw / cfg.quoteIncrement) * cfg.quoteIncrement;
        if (d * (be - p.stop) > 0 && d * (bar.c - be) > 0) { p.stop = be; p.beMoved = true; }
      }
    }
  }
  // 4. Waardering op slot van de candle
  const k = costModel(cfg), eq = equity(b, bar.c, k, cfg);
  b.curve.push([bar.t + M15, eq]);
  b.bars++;
  if (b.qty > 0) b.barsInMarket++;
  if (b.kind !== 'benchmark') {
    if (eq <= b.dayStartEq * (1 - cfg.risk.dayLoss)) b.dayLocked = true;
    if (eq <= b.startEq * (1 - cfg.risk.weekLoss)) b.weekLocked = true;
  }
  return events;
}

function archive(b, cfg) {
  const ts = tradeStats(b.trades), cs = curveStats(b.curve, b.startEq);
  return { weekStart: b.weekStart, weekEnd: b.nextWeek, label: localStamp(b.weekStart).slice(0, 10), strategy: b.strategy,
    partial: b.partial, startEq: b.startEq, endEq: cs.endEq, pnl: cs.pnl, pct: cs.pct, maxDdEur: cs.maxDdEur, maxDdPct: cs.maxDdPct,
    sharpe: cs.sharpe, sortino: cs.sortino, dailyReturns: cs.dailyReturns, exposure: b.bars ? b.barsInMarket / b.bars : 0,
    weekLocked: b.weekLocked, trades: b.trades, stats: ts, refused: b.refused.length,
    dailyCloses: dailyCloses(b.curve), curve: hourly(b.curve) };
}

// Uurpunten bewaren in het archief (dagrapporten over afgesloten weken).
function hourly(curve) {
  const out = curve.filter(([t]) => t % H1 === 0);
  if (curve.length && out[out.length - 1] !== curve[curve.length - 1]) out.push(curve[curve.length - 1]);
  return out;
}

function dailyCloses(curve) {
  const m = new Map();
  for (const [t, v] of curve) m.set(localStamp(t - 1).slice(0, 10), v);
  return [...m.entries()];
}

// Weekovergang. weekMode 'close': open posities sluiten (versie 1.0.0). weekMode 'carry': boekhoudkundige reset,
// de positie loopt door en het boek wordt zonder transactie herschaald naar € weekCapital.
// De kopen-en-houden-benchmark loopt altijd door (één aankoop, geen wekelijkse kosten).
function rollover(S, at, price, cfg) {
  const old = S.books, k = costModel(cfg), carried = {};
  for (const [id, b] of Object.entries(old)) {
    if (b.pending) b.pending = null;
    const carry = b.kind === 'benchmark' || cfg.weekMode === 'carry';
    if (!carry && b.position) closePosition(b, at, price, 'Weekafsluiting', 'market', cfg);
    const eq = equity(b, price, k, cfg);
    if (b.curve.length) b.curve[b.curve.length - 1] = [b.curve[b.curve.length - 1][0], eq];
    const key = b.kind === 'shadow' ? b.strategy : b.id;
    S.weeks[key].push(archive(b, cfg));
    if (S.weeks[key].length > 104) S.weeks[key].shift();
    if (carry && b.qty > 0 && eq > 0) carried[id] = { b, s: cfg.weekCapital / eq };
  }
  const sel = selectChampion(S, cfg);
  S.championLog.unshift({ t: at, from: S.champion, to: sel.champion, log: sel.log });
  if (S.championLog.length > 52) S.championLog.pop();
  if (sel.changed) note(S, at, `STRATEGIEWISSEL: ${S.champion} -> ${sel.champion}. ${sel.log.join(' | ')}`);
  const champChanged = sel.champion !== S.champion;
  S.champion = sel.champion;
  openBooks(S, at, cfg, false);
  for (const [id, { b, s }] of Object.entries(carried)) {
    const nb = S.books[id];
    // Officieel boek met andere strategie: positie van de oude strategie niet meenemen maar sluiten.
    if (id === 'official' && champChanged && b.position) {
      closePosition(b, at, price, 'Strategiewissel', 'market', cfg);
      continue;
    }
    nb.cash = b.cash * s; nb.qty = b.qty * s; nb.boughtOnce = true;
    if (b.position) nb.position = { ...b.position, qty: b.position.qty * s, feeIn: b.position.feeIn * s,
      slipIn: b.position.slipIn * s, riskEur: b.position.riskEur * s, funding: (b.position.funding ?? 0) * s, carriedFrom: b.weekStart };
  }
  note(S, at, `NIEUWE WEEK: elk boek start met €${cfg.weekCapital.toFixed(2)}; champion ${S.champion}` +
    (cfg.weekMode === 'carry' && Object.keys(carried).length ? ` (${Object.keys(carried).length} positie(s) doorgeschoven)` : ''));
}

function decide(S, P, t, cfg, evalFn = evaluate) {
  const ctx = contextAt(P, t), out = [];
  for (const b of Object.values(S.books)) {
    if (b.kind === 'benchmark') continue;
    if (b.position) { b.lastDecision = { t, action: 'BEWAKEN', reason: `${b.position.d < 0 ? 'Short' : 'Long'} open: SL ${b.position.stop.toFixed(2)}, TP ${b.position.target.toFixed(2)}` }; continue; }
    if (b.pending) { b.lastDecision = { t, action: 'ORDER', reason: 'Limietorder staat open' }; continue; }
    if (S.halted) { b.lastDecision = { t, action: 'GESTOPT', reason: `Kill switch actief: ${S.halted.reason}` }; continue; }
    if (b.strategy === 'none') { b.lastDecision = { t, action: 'GEEN HANDEL', reason: 'Geen strategie voldoet aan de wisselregel' }; continue; }
    const ev = evalFn(b.strategy, P, ctx, cfg.params?.[b.strategy] ?? null, cfg.market === 'futures' && !!cfg.allowShort);
    if (!ev.signal) { b.lastDecision = { t, action: 'WACHT', reason: ev.reason, measured: ev.measured, regime: ev.regime }; continue; }
    const chk = checkSignal(ev.signal, b, { t, dataAgeMs: 0 }, cfg);
    if (!chk.ok) {
      b.lastDecision = { t, action: 'GEWEIGERD', reason: chk.reason, measured: ev.measured, regime: ev.regime };
      b.refused.push({ t, strategy: b.strategy, reason: chk.reason });
      if (b.refused.length > 500) b.refused.shift();
      continue;
    }
    const o = { ...chk.order, regime: ev.regime?.state, type: ev.signal.type, validUntil: t + cfg.limitEntryValidBars * M15 };
    b.pending = o;
    const verb = o.side === 'short' ? 'SHORT' : 'KOOP';
    b.lastDecision = { t, action: o.type === 'market' ? `${verb} (markt)` : `${verb} (limiet)`, reason: ev.reason, measured: ev.measured,
      order: { side: o.side, price: o.price, stop: o.stop, target: o.target, qty: o.qty, riskEur: o.riskEur, rr: o.rr }, regime: ev.regime };
    out.push({ book: b.id, ...b.lastDecision });
  }
  return out;
}

// data: { d1, h1, m15 } candles. now: huidige tijd (ms). opts.startAt: eerste candle-tijd (backtest).
export function processBars(S, data, now, cfg = base, opts = {}) {
  const m15 = closedOnly(normalize(data.m15), M15, now);
  const h1 = closedOnly(normalize(data.h1), H1, now), d1 = closedOnly(normalize(data.d1), cfg.bar.d1, now);
  if (!m15.length || !h1.length) throw new Error('Onvoldoende candles');
  const P = prepare({ d1, h1 });
  if (S.lastT == null) {
    const first = opts.startAt != null ? m15.find(x => x.t >= opts.startAt) : m15[m15.length - 1];
    if (!first) throw new Error('Geen candles na startmoment');
    S.lastT = first.t - M15; S.startedAt = first.t;
    const ws = weekStart(first.t);
    openBooks(S, ws, cfg, first.t > ws);
    note(S, first.t, `GESTART: paper-portfolio €${cfg.weekCapital} BTC-EUR (${S.mode}), champion ${S.champion} (startkeuze zonder bewijs)`);
  }
  const events = [];
  const hold = () => {
    for(const b of Object.values(S.books)) if(b.kind!=='benchmark'){
      b.pending=null;
      b.lastDecision={t:now,action:'WACHT',reason:'Onderbroken koersreeks, productcontrole of pauze'};
    }
  };
  if(opts.blocked) hold();
  let processed = 0;
  for (const bar of m15) {
    if (bar.t <= S.lastT) continue;
    const missing = Math.round((bar.t - S.lastT) / M15) - 1;
    if (missing > 0) { S.gaps += missing; note(S, bar.t, `DATAGAT: ${missing} candles van 15 min ontbreken; geen fills gesimuleerd in het gat`); }
    if (bar.t >= S.books.official.nextWeek) {
      const ws = weekStart(bar.t);
      rollover(S, S.books.official.nextWeek, S.lastClose ?? bar.o, cfg);
      if (ws !== S.books.official.weekStart) openBooks(S, ws, cfg, true);
    }
    if(missing>0 || opts.blocked) hold();
    for (const b of Object.values(S.books)) for (const tr of stepBook(b, bar, cfg)) events.push({ type: 'trade', ...tr });
    S.lastT = bar.t; S.lastClose = bar.c; processed++;
    const close = bar.t + M15;
    // MARKTEN-03: geen beslissing op grenzen waarvan H1/H4/D1-invoer ontbreekt (opts.noDecision, zie history.mjs).
    if (!opts.blocked && missing===0 && close % H1 === 0 && !opts.noDecision?.has(close)) for (const d of decide(S, P, close, cfg, opts.evaluate)) events.push({ type: 'order', ...d });
  }
  return { processed, events };
}

export function snapshot(S, cfg = base) {
  const books = {};
  for (const [id, b] of Object.entries(S.books ?? {})) {
    const ts = tradeStats(b.trades), cs = curveStats(b.curve, b.startEq);
    books[id] = { id, kind: b.kind, strategy: b.strategy, weekStart: b.weekStart, partial: b.partial,
      startEq: b.startEq, equity: cs.endEq, pnl: cs.pnl, pct: cs.pct, realized: ts.realized,
      unrealized: cs.endEq - b.startEq - ts.realized, maxDdPct: cs.maxDdPct, trades: ts.trades, winRate: ts.winRate,
      profitFactor: ts.profitFactor, fees: ts.fees, exposure: b.bars ? b.barsInMarket / b.bars : 0,
      position: b.position, pending: b.pending, lastDecision: b.lastDecision, dayLocked: b.dayLocked, weekLocked: b.weekLocked,
      pauseUntil: b.pauseUntil };
  }
  return { version: S.version, product: S.product, market: S.market ?? cfg.market ?? 'spot', mode: S.mode, champion: S.champion, halted: S.halted, lastT: S.lastT,
    lastClose: S.lastClose, gaps: S.gaps, books, notes: S.notes.slice(0, 20) };
}
