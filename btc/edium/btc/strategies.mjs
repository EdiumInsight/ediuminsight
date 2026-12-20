// Vier kandidaat-strategieën + regimefilter. Alleen long (spot). Elke strategie levert een signaal
// MET stop-loss en take-profit, of een reden waarom ze wacht. Beslissingen gebruiken uitsluitend
// gesloten candles: d1 (dag, UTC), h1 en h4 (afgeleid van h1).
import { aggregate, lastClosedIndex } from './candles.mjs';
import { adx, atr, bollinger, donchian, ema, rollingPercentile, rsi, sma } from './indicators.mjs';
import { config } from './config.mjs';

const H1 = config.bar.h1, H4 = config.bar.h4, D1 = config.bar.d1;

// Eenmalige berekening van alle indicatorreeksen (alleen terugkijkend, dus zonder vooruitkijken).
export function prepare({ d1, h1 }) {
  const h4 = aggregate(h1, H1, H4);
  const c1 = h1.map(x => x.c), c4 = h4.map(x => x.c), cd = d1.map(x => x.c);
  const atr1 = atr(h1), bb1 = bollinger(c1);
  const atrPct1 = atr1.map((v, i) => (v == null ? null : v / c1[i]));
  return {
    d1, h1, h4,
    d1ema200: ema(cd, 200), d1ema50: ema(cd, 50),
    h4ema20: ema(c4, 20), h4ema50: ema(c4, 50), h4atr: atr(h4), h4don: donchian(h4, 20),
    h4volSma: sma(h4.map(x => x.v), 20),
    h1atr: atr1, h1rsi: rsi(c1), h1bb: bb1, h1adx: adx(h1),
    h1bwPct: rollingPercentile(bb1.map(b => (b ? b.width : null)), 720),
    h1atrPct: rollingPercentile(atrPct1, 720),
  };
}

// Context op beslismoment t (= sluitingstijd van een h1-candle).
export function contextAt(P, t) {
  const i1 = lastClosedIndex(P.h1, H1, t), i4 = lastClosedIndex(P.h4, H4, t), id = lastClosedIndex(P.d1, D1, t);
  return { t, i1, i4, id, new4h: i4 >= 0 && P.h4[i4].t + H4 === t, price: i1 >= 0 ? P.h1[i1].c : null };
}

const none = (strategy, reason, measured = {}) => ({ strategy, signal: null, reason, measured });
const long = (strategy, s) => ({ strategy, signal: { strategy, version: VERSIONS[strategy], side: 'long', ...s }, reason: s.reason, measured: s.measured });
const short = (strategy, s) => ({ strategy, signal: { strategy, version: VERSIONS[strategy], side: 'short', ...s }, reason: s.reason, measured: s.measured });

export const VERSIONS = Object.freeze({ trend: '1.0.0', donchian: '1.0.0', meanrev: '1.0.0', squeeze: '1.0.0' });
export const NAMES = Object.freeze({ trend: 'Trendvolger', donchian: 'Donchian-uitbraak', meanrev: 'Mean reversion', squeeze: 'Volatiliteitsuitbraak' });

// Regimefilter: geen nieuwe trades bij extreme volatiliteit.
export function regime(P, ctx) {
  const pct = P.h1atrPct[ctx.i1], ad = P.h1adx[ctx.i1];
  const state = pct != null && pct > config.risk.extremeVolPct ? 'extreem'
    : ad == null ? 'onbekend' : ad > 25 ? 'trend' : ad < 20 ? 'zijwaarts' : 'neutraal';
  return { state, atrPercentile: pct, adx: ad };
}

const S = {
  // Trend: dagtrend omhoog (slot > EMA200 dag) en EMA20 kruist EMA50 omhoog op 4u.
  trend(P, c) {
    if (!c.new4h) return none('trend', 'Wacht op slot van 4u-candle');
    const e200 = P.d1ema200[c.id], e20 = P.h4ema20[c.i4], e50 = P.h4ema50[c.i4];
    const p20 = P.h4ema20[c.i4 - 1], p50 = P.h4ema50[c.i4 - 1], a = P.h4atr[c.i4];
    if ([e200, e20, e50, p20, p50, a].some(v => v == null)) return none('trend', 'Indicatoropwarming');
    const close4 = P.h4[c.i4].c, dayClose = P.d1[c.id].c;
    const m = { dagslot: dayClose, ema200dag: e200, ema20: e20, ema50: e50, atr4u: a };
    if (dayClose <= e200) return none('trend', 'Dagtrend niet omhoog (slot onder EMA200)', m);
    if (!(p20 <= p50 && e20 > e50)) return none('trend', 'Geen kruising EMA20 boven EMA50 (4u)', m);
    return long('trend', { type: 'limit', price: close4, stop: close4 - 2 * a, target: close4 + 5 * a, // doel 2,5R bruto: nodig om na kosten ≥ 1,5R te halen
      atr: a, timeStopMs: 7 * D1, reason: 'EMA20 kruist EMA50 omhoog in dagtrend omhoog', measured: m });
  },
  // Donchian: 4u-slot boven hoogste hoog van 20 candles, met volume boven gemiddelde.
  donchian(P, c) {
    if (!c.new4h) return none('donchian', 'Wacht op slot van 4u-candle');
    const d = P.h4don[c.i4], vs = P.h4volSma[c.i4 - 1], a = P.h4atr[c.i4];
    if (!d || vs == null || a == null) return none('donchian', 'Indicatoropwarming');
    const b = P.h4[c.i4], m = { slot: b.c, kanaalHoog: d.high, kanaalMidden: d.mid, volume: b.v, volumeGem: vs };
    if (b.c <= d.high) return none('donchian', 'Geen slot boven 20-candle-hoog', m);
    if (!(b.v > vs)) return none('donchian', 'Uitbraak zonder volume boven gemiddelde', m);
    const stop = Math.max(Math.min(d.mid, b.c - 0.5 * a), b.c - 2.5 * a), risk = b.c - stop; // midden kanaal, begrensd op 0,5–2,5 × ATR
    return long('donchian', { type: 'market', price: b.c, stop, target: b.c + 3 * risk, atr: a,
      timeStopMs: 5 * D1, reason: 'Slot boven 20-candle-hoog met volume', measured: m });
  },
  // Mean reversion: alleen zijwaarts (ADX < 20), RSI < 30 en slot onder onderste Bollinger-band.
  meanrev(P, c) {
    const r = P.h1rsi[c.i1], bb = P.h1bb[c.i1], ad = P.h1adx[c.i1], a = P.h1atr[c.i1];
    if ([r, bb, ad, a].some(v => v == null)) return none('meanrev', 'Indicatoropwarming');
    const close = P.h1[c.i1].c, m = { rsi: r, adx: ad, bandOnder: bb.lower, bandMidden: bb.mid };
    if (ad >= 20) return none('meanrev', 'Markt niet zijwaarts (ADX ≥ 20)', m);
    if (!(r < 30 && close < bb.lower)) return none('meanrev', 'Geen overreactie (RSI ≥ 30 of boven band)', m);
    return long('meanrev', { type: 'limit', price: close, stop: close - 1.5 * a, target: bb.mid, atr: a,
      timeStopMs: 2 * D1, reason: 'Overreactie onder band in zijwaartse markt', measured: m });
  },
  // Squeeze: bandbreedte recent in laagste 10% van 30 dagen, nu slot boven bovenste band.
  squeeze(P, c) {
    const bb = P.h1bb[c.i1], a = P.h1atr[c.i1];
    if (!bb || a == null || c.i1 < 20) return none('squeeze', 'Indicatoropwarming');
    let squeezed = false;
    for (let j = c.i1 - 1; j >= Math.max(0, c.i1 - 8); j--) if (P.h1bwPct[j] != null && P.h1bwPct[j] <= 0.1) squeezed = true;
    const close = P.h1[c.i1].c;
    let low = Infinity;
    for (let j = c.i1 - 20; j < c.i1; j++) low = Math.min(low, P.h1[j].l);
    const m = { slot: close, bandBoven: bb.upper, squeezeRecent: squeezed, bodem20: low };
    if (!squeezed) return none('squeeze', 'Geen recente lage volatiliteit', m);
    if (close <= bb.upper) return none('squeeze', 'Geen uitbraak boven band', m);
    const stop = Math.max(Math.min(low, close - 0.5 * a), close - 2.5 * a), risk = close - stop; // onder squeeze-range, begrensd op 0,5–2,5 × ATR
    return long('squeeze', { type: 'market', price: close, stop, target: close + 3 * risk, atr: a,
      timeStopMs: 3 * D1, reason: 'Uitbraak na lage volatiliteit', measured: m });
  },
};

// Spiegelbeeldige short-regels (alleen futures-modus, BTC-OPT-03).
const SS = {
  trend(P, c) {
    if (!c.new4h) return none('trend', 'Wacht op slot van 4u-candle');
    const e200 = P.d1ema200[c.id], e20 = P.h4ema20[c.i4], e50 = P.h4ema50[c.i4];
    const p20 = P.h4ema20[c.i4 - 1], p50 = P.h4ema50[c.i4 - 1], a = P.h4atr[c.i4];
    if ([e200, e20, e50, p20, p50, a].some(v => v == null)) return none('trend', 'Indicatoropwarming');
    const close4 = P.h4[c.i4].c, dayClose = P.d1[c.id].c, m = { dagslot: dayClose, ema200dag: e200, ema20: e20, ema50: e50, atr4u: a };
    if (dayClose >= e200) return none('trend', 'Dagtrend niet omlaag', m);
    if (!(p20 >= p50 && e20 < e50)) return none('trend', 'Geen kruising EMA20 onder EMA50 (4u)', m);
    return short('trend', { type: 'limit', price: close4, stop: close4 + 2 * a, target: close4 - 5 * a, atr: a,
      timeStopMs: 7 * D1, reason: 'EMA20 kruist EMA50 omlaag in dagtrend omlaag', measured: m });
  },
  donchian(P, c) {
    if (!c.new4h) return none('donchian', 'Wacht op slot van 4u-candle');
    const d = P.h4don[c.i4], vs = P.h4volSma[c.i4 - 1], a = P.h4atr[c.i4];
    if (!d || vs == null || a == null) return none('donchian', 'Indicatoropwarming');
    const b = P.h4[c.i4], m = { slot: b.c, kanaalLaag: d.low, kanaalMidden: d.mid, volume: b.v, volumeGem: vs };
    if (b.c >= d.low) return none('donchian', 'Geen slot onder 20-candle-laag', m);
    if (!(b.v > vs)) return none('donchian', 'Uitbraak omlaag zonder volume', m);
    const stop = Math.min(Math.max(d.mid, b.c + 0.5 * a), b.c + 2.5 * a), risk = stop - b.c;
    return short('donchian', { type: 'market', price: b.c, stop, target: b.c - 3 * risk, atr: a,
      timeStopMs: 5 * D1, reason: 'Slot onder 20-candle-laag met volume', measured: m });
  },
  meanrev(P, c) {
    const r = P.h1rsi[c.i1], bb = P.h1bb[c.i1], ad = P.h1adx[c.i1], a = P.h1atr[c.i1];
    if ([r, bb, ad, a].some(v => v == null)) return none('meanrev', 'Indicatoropwarming');
    const close = P.h1[c.i1].c, m = { rsi: r, adx: ad, bandBoven: bb.upper, bandMidden: bb.mid };
    if (ad >= 20) return none('meanrev', 'Markt niet zijwaarts (ADX ≥ 20)', m);
    if (!(r > 70 && close > bb.upper)) return none('meanrev', 'Geen overreactie omhoog', m);
    return short('meanrev', { type: 'limit', price: close, stop: close + 1.5 * a, target: bb.mid, atr: a,
      timeStopMs: 2 * D1, reason: 'Overreactie boven band in zijwaartse markt', measured: m });
  },
  squeeze(P, c) {
    const bb = P.h1bb[c.i1], a = P.h1atr[c.i1];
    if (!bb || a == null || c.i1 < 20) return none('squeeze', 'Indicatoropwarming');
    let squeezed = false;
    for (let j = c.i1 - 1; j >= Math.max(0, c.i1 - 8); j--) if (P.h1bwPct[j] != null && P.h1bwPct[j] <= 0.1) squeezed = true;
    const close = P.h1[c.i1].c;
    let high = -Infinity;
    for (let j = c.i1 - 20; j < c.i1; j++) high = Math.max(high, P.h1[j].h);
    const m = { slot: close, bandOnder: bb.lower, squeezeRecent: squeezed, top20: high };
    if (!squeezed) return none('squeeze', 'Geen recente lage volatiliteit', m);
    if (close >= bb.lower) return none('squeeze', 'Geen uitbraak onder band', m);
    const stop = Math.min(Math.max(high, close + 0.5 * a), close + 2.5 * a), risk = stop - close;
    return short('squeeze', { type: 'market', price: close, stop, target: close - 3 * risk, atr: a,
      timeStopMs: 3 * D1, reason: 'Uitbraak omlaag na lage volatiliteit', measured: m });
  },
};

export const STRATEGIES = Object.freeze(Object.keys(S));

// params (optioneel, per strategie): { slAtr, tpR, dayFilter }
//   slAtr     stop = instap − slAtr × ATR van het strategie-tijdframe (vervangt de standaardstop)
//   tpR       doel = instap + tpR × (instap − stop)
//   dayFilter alleen long als het dagslot boven de EMA200 (dag) ligt
// Zonder params gelden de regels van versie 1.0.0.
export function evaluate(strategy, P, ctx, params = null, allowShort = false) {
  if (!S[strategy]) throw new Error('Onbekende strategie: ' + strategy);
  if (ctx.i1 < 0) return none(strategy, 'Geen gesloten candles');
  const reg = regime(P, ctx);
  if (reg.state === 'extreem') return none(strategy, 'Extreme volatiliteit: geen nieuwe trades', reg);
  const e = P.d1ema200[ctx.id], dc = P.d1[ctx.id]?.c;
  const dayUp = e != null && dc > e, dayDown = e != null && dc < e;
  let out = params?.dayFilter && !dayUp ? none(strategy, 'Dagtrendfilter: dagslot niet boven EMA200') : S[strategy](P, ctx);
  if (!out.signal && allowShort) {
    const sh = params?.dayFilter && !dayDown ? none(strategy, 'Dagtrendfilter: dagslot niet onder EMA200') : SS[strategy](P, ctx);
    out = sh.signal ? sh : { ...out, reason: `${out.reason}; short: ${sh.reason}` };
  }
  out.regime = reg;
  if (out.signal && params && params.slAtr > 0 && params.tpR > 0) {
    const sg = out.signal, d = sg.side === 'short' ? -1 : 1, stop = sg.price - d * params.slAtr * sg.atr;
    out.signal = { ...sg, stop, target: sg.price + d * params.tpR * d * (sg.price - stop), params };
  }
  return out;
}
