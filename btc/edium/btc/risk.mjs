// RiskManager: keurt elk signaal vóór verzending goed of af en bepaalt de positiegrootte.
// Eén overtreding = weigering met reden. Geen enkele order zonder stop-loss én take-profit.
import { config as base } from './config.mjs';

const floorTo = (v, inc) => Math.floor(v / inc + 1e-9) * inc;
const roundTo = (v, inc) => Math.round(v / inc) * inc;

// Kosten per BTC voor in- en uitstap. Taker-fills krijgen ook halve spread + slippage.
export function costModel(cfg = base) {
  const slip = (cfg.slippageBps + cfg.halfSpreadBps) / 1e4;
  return {
    entry: type => (type === 'market' ? cfg.fees.taker + slip : cfg.fees.maker),
    exitTarget: cfg.fees.maker,
    exitStop: cfg.fees.taker + slip,
    slip,
  };
}

// Netto risico-rendement per BTC na kosten.
export function rewardRisk(sig, cfg = base) {
  const k = costModel(cfg), e = sig.price, d = sig.side === 'short' ? -1 : 1, inCost = e * k.entry(sig.type);
  const reward = d * (sig.target - e) - inCost - sig.target * k.exitTarget;
  const risk = d * (e - sig.stop) + inCost + sig.stop * k.exitStop;
  return { reward, risk, rr: risk > 0 ? reward / risk : -Infinity };
}

export function checkSignal(sig, book, market, cfg = base) {
  const r = cfg.risk;
  if (!sig) return { ok: false, reason: 'Geen signaal' };
  if (!(sig.stop > 0) || !(sig.target > 0)) return { ok: false, reason: 'Geweigerd: stop-loss of take-profit ontbreekt' };
  const fut = cfg.market === 'futures';
  if (sig.side !== 'long' && !(fut && cfg.allowShort && sig.side === 'short')) return { ok: false, reason: 'Geweigerd: short alleen in futures-modus' };
  const d = sig.side === 'short' ? -1 : 1;
  const s = { ...sig, stop: roundTo(sig.stop, cfg.quoteIncrement), target: roundTo(sig.target, cfg.quoteIncrement),
    price: roundTo(sig.price, cfg.quoteIncrement) };
  if (!(d * (s.price - s.stop) > 0 && d * (s.target - s.price) > 0)) return { ok: false, reason: 'Geweigerd: SL/TP aan verkeerde kant van instap' };
  if (!(market.dataAgeMs >= 0 && market.dataAgeMs <= r.maxDataAgeMs)) return { ok: false, reason: 'Geweigerd: koersdata niet vers' };
  if (book.position || book.pending) return { ok: false, reason: 'Geweigerd: er staat al een positie of order open' };
  if (book.weekLocked) return { ok: false, reason: 'Geweigerd: weekverlieslimiet bereikt' };
  if (book.dayLocked) return { ok: false, reason: 'Geweigerd: dagverlieslimiet bereikt' };
  if (book.pauseUntil && market.t < book.pauseUntil) return { ok: false, reason: `Geweigerd: pauze na ${r.lossStreak} verliezen op rij` };
  if (s.atr > 0) {
    const dist = d * (s.price - s.stop) / s.atr;
    if (dist < r.minStopAtr) return { ok: false, reason: `Geweigerd: stop te krap (${dist.toFixed(2)} × ATR < ${r.minStopAtr})` };
    if (dist > r.maxStopAtr) return { ok: false, reason: `Geweigerd: stop te ruim (${dist.toFixed(2)} × ATR > ${r.maxStopAtr})` };
  }
  const rr = rewardRisk(s, cfg);
  if (!(rr.rr >= r.minRewardRisk)) return { ok: false, reason: `Geweigerd: R:R na kosten ${rr.rr.toFixed(2)} < ${r.minRewardRisk}`, rr: rr.rr };
  const budget = book.startEq * r.perTrade;
  const k = costModel(cfg);
  const maxQty = fut ? cfg.futures.maxLeverage * book.cash / s.price : book.cash / (s.price * (1 + k.entry(s.type)));
  const qty = floorTo(Math.min(budget / rr.risk, maxQty), cfg.baseIncrement);
  if (!(qty >= cfg.baseMinSize - 1e-12)) return { ok: false, reason: fut ? 'Geweigerd: risicobudget te klein voor 1 contract' : 'Geweigerd: positie kleiner dan minimale ordergrootte' };
  return { ok: true, order: { ...s, qty, riskEur: qty * rr.risk, rr: rr.rr, leverage: fut ? (qty * s.price) / book.cash : 1 } };
}
