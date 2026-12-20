// Indicatoren op gesloten candles. Invoer: arrays van {t,o,h,l,c,v} oplopend in tijd.
// Uitvoer: arrays van gelijke lengte; null zolang er te weinig historie is.

export function ema(values, n) {
  const k = 2 / (n + 1), out = new Array(values.length).fill(null);
  let prev = null, sum = 0;
  for (let i = 0; i < values.length; i++) {
    if (i < n - 1) { sum += values[i]; continue; }
    if (i === n - 1) { sum += values[i]; prev = sum / n; out[i] = prev; continue; }
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function sma(values, n) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

function trueRange(bars, i) {
  const b = bars[i];
  if (i === 0) return b.h - b.l;
  const pc = bars[i - 1].c;
  return Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
}

// Wilder ATR
export function atr(bars, n = 14) {
  const out = new Array(bars.length).fill(null);
  let v = 0;
  for (let i = 0; i < bars.length; i++) {
    const tr = trueRange(bars, i);
    if (i < n) { v += tr / n; if (i === n - 1) out[i] = v; continue; }
    v = (v * (n - 1) + tr) / n;
    out[i] = v;
  }
  return out;
}

// Wilder RSI
export function rsi(closes, n = 14) {
  const out = new Array(closes.length).fill(null);
  let g = 0, l = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (i <= n) {
      g += Math.max(d, 0) / n; l += Math.max(-d, 0) / n;
      if (i === n) out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
      continue;
    }
    g = (g * (n - 1) + Math.max(d, 0)) / n;
    l = (l * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}

export function bollinger(closes, n = 20, k = 2) {
  const out = new Array(closes.length).fill(null);
  for (let i = n - 1; i < closes.length; i++) {
    let m = 0;
    for (let j = i - n + 1; j <= i; j++) m += closes[j];
    m /= n;
    let v = 0;
    for (let j = i - n + 1; j <= i; j++) v += (closes[j] - m) ** 2;
    const sd = Math.sqrt(v / n);
    out[i] = { lower: m - k * sd, mid: m, upper: m + k * sd, width: m ? (2 * k * sd) / m : 0 };
  }
  return out;
}

// Wilder ADX
export function adx(bars, n = 14) {
  const out = new Array(bars.length).fill(null);
  let tr = 0, pdm = 0, mdm = 0, adxv = null;
  const dxs = [];
  for (let i = 1; i < bars.length; i++) {
    const up = bars[i].h - bars[i - 1].h, dn = bars[i - 1].l - bars[i].l;
    const p = up > dn && up > 0 ? up : 0, m = dn > up && dn > 0 ? dn : 0, t = trueRange(bars, i);
    if (i <= n) { tr += t; pdm += p; mdm += m; if (i < n) continue; }
    else { tr = tr - tr / n + t; pdm = pdm - pdm / n + p; mdm = mdm - mdm / n + m; }
    const pdi = tr ? 100 * pdm / tr : 0, mdi = tr ? 100 * mdm / tr : 0;
    const dx = pdi + mdi ? 100 * Math.abs(pdi - mdi) / (pdi + mdi) : 0;
    dxs.push(dx);
    if (dxs.length < n) continue;
    adxv = dxs.length === n ? dxs.reduce((a, b) => a + b, 0) / n : (adxv * (n - 1) + dx) / n;
    out[i] = adxv;
  }
  return out;
}

// Hoogste hoog / laagste laag van de n candles VÓÓR i (exclusief i).
export function donchian(bars, n = 20) {
  return bars.map((_, i) => {
    if (i < n) return null;
    let hi = -Infinity, lo = Infinity;
    for (let j = i - n; j < i; j++) { hi = Math.max(hi, bars[j].h); lo = Math.min(lo, bars[j].l); }
    return { high: hi, low: lo, mid: (hi + lo) / 2 };
  });
}

// Percentiel (0..1) van values[i] binnen het venster [i-lookback, i).
export function rollingPercentile(values, lookback) {
  return values.map((v, i) => {
    if (v == null || i < lookback) return null;
    let below = 0, count = 0;
    for (let j = i - lookback; j < i; j++) {
      if (values[j] == null) continue;
      count++;
      if (values[j] < v) below++;
    }
    return count ? below / count : null;
  });
}
