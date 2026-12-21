// MARKTEN-03 · volledigheid en actualiteit van de historie vóór afhankelijke beslissingen.
// Afhankelijkheden (strategies.mjs prepare/contextAt):
//   beslissing op uurgrens c  -> uurcandle die eindigt op c (H1), laatste volledige H4 (4 opeenvolgende H1, alleen volle
//   blokken) en de laatste volledige daycandle (D1) vóór c; indicatoren: H1 tot 720 (+20) uur terug, H4 EMA20/50,
//   Donchian 20, D1 EMA50/200. M15 alleen voor afwikkeling en stappen.
// Regels (geen verzonnen candles):
//   - Gat in de bron: in dat uur (of die dag) ontbreken ook alle kwartiercandles -> zichtbaar gat, geen beslissing op
//     grenzen die van die candle afhangen.
//   - Ontbrekende H1/D1 terwijl kwartiercandles er wel zijn -> onvolledige invoer: verwerking uitgesteld en gericht
//     opnieuw opgehaald. Kort na sluiting (publicatievertraging) alleen wachten, zonder fout.
//   - Wordt zo'n candle al langer dan 24 uur waargenomen als ontbrekend (S.holeSeen, ondanks opnieuw ophalen bij elke
//     run), dan wordt hij expliciet als bron-gat vastgelegd (S.sourceGaps) zodat er geen permanente blokkade ontstaat; afhankelijke beslissingen vervallen.
//   - Aanloop: minimaal 740 uurcandles in de 31 dagen en 200 daycandles vóór de eerste te verwerken candle.
export const H1 = 3600e3, H4 = 4 * H1, D1 = 86400e3, M15 = 15 * 60e3;
export const GRACE_H1 = 20 * 60e3, GRACE_D1 = 90 * 60e3, CLASSIFY_AFTER = 24 * H1;
export const NEED_H1 = 740, NEED_H1_WINDOW = 31 * D1, NEED_D1 = 200;

const iso = t => new Date(t).toISOString().replace(':00.000Z', 'Z');

// m15, h1, d1: gesorteerde candlelijsten (open-tijden). from: eerste te verwerken kwartiercandle (open-tijd).
// lastClose: sluiting van de laatste beschikbare kwartiercandle. seriesStart: eerste kwartiercandle van de meetreeks.
export function checkHistory({ m15, h1, d1, from, lastClose, seriesStart, now, sourceGaps = [], holeSeen = {} }) {
  const out = { holes: [], waiting: [], excused: [], newSourceGaps: [], noDecision: new Set(), cutoff: lastClose, errors: [], warnings: [] };
  if (from == null || lastClose == null || from + M15 > lastClose) return out;
  const q = new Set(m15.map(x => x.t)), hs = new Set(h1.map(x => x.t)), ds = new Set(d1.map(x => x.t));
  const known = new Set(sourceGaps.map(g => g.span + ':' + g.t));
  const quarterIn = (a, b) => { for (let t = a; t < b; t += M15) if (q.has(t)) return true; return false; };
  const block = (c, why) => { out.noDecision.add(c); };

  // Aanloop vóór de eerste te verwerken candle.
  const h1Warm = h1.filter(x => x.t >= from - NEED_H1_WINDOW && x.t < from).length;
  const d1Warm = d1.filter(x => x.t + D1 <= from).length;
  if (h1Warm < NEED_H1 || d1Warm < NEED_D1)
    out.errors.push(`Onvoldoende aanloopdata vóór ${iso(from)}: ${h1Warm}/${NEED_H1} uurcandles (31 d), ${d1Warm}/${NEED_D1} daycandles`);

  // H1-gaten in het venster dat indicatoren en beslissingen raakt.
  const scanFrom = Math.floor((from - NEED_H1_WINDOW) / H1) * H1;
  for (let t = scanFrom; t + H1 <= lastClose; t += H1) {
    if (hs.has(t)) continue;
    const h4End = Math.floor(t / H4) * H4 + H4;
    const affects = c => { for (let c2 = Math.max(t + H1, from + M15); c2 < h4End + H4; c2 += H1) block(c2); };
    if (t < seriesStart) { out.warnings.push(`Aanloop: uurcandle ${iso(t)} ontbreekt bij de bron`); continue; }
    if (!quarterIn(t, t + H1) || known.has('h1:' + t)) { out.excused.push({ span: 'h1', t }); affects(); continue; }
    if (t + H1 > now - GRACE_H1) { out.waiting.push({ span: 'h1', t }); out.cutoff = Math.min(out.cutoff, t + H1 - M15); continue; }
    if (now - (holeSeen['h1:' + t] ?? now) >= CLASSIFY_AFTER) { out.newSourceGaps.push({ span: 'h1', t }); affects(); continue; }
    out.holes.push({ span: 'h1', t }); out.cutoff = Math.min(out.cutoff, t + H1 - M15);
  }
  // D1-gaten: beslissingen op dag d+1 hangen af van dag d.
  const dScan = Math.floor((from - (NEED_D1 + 10) * D1) / D1) * D1;
  for (let d = dScan; d + D1 <= lastClose; d += D1) {
    if (ds.has(d)) continue;
    const affects = () => { for (let c = Math.max(d + D1, Math.ceil((from + M15) / H1) * H1); c <= d + 2 * D1; c += H1) block(c); };
    if (d < Math.floor(seriesStart / D1) * D1) { out.warnings.push(`Aanloop: daycandle ${iso(d)} ontbreekt bij de bron`); continue; }
    if (!quarterIn(d, d + D1) || known.has('d1:' + d)) { out.excused.push({ span: 'd1', t: d }); affects(); continue; }
    if (d + D1 > now - GRACE_D1) { out.waiting.push({ span: 'd1', t: d }); out.cutoff = Math.min(out.cutoff, d + D1 - M15); continue; }
    if (now - (holeSeen['d1:' + d] ?? now) >= CLASSIFY_AFTER) { out.newSourceGaps.push({ span: 'd1', t: d }); affects(); continue; }
    out.holes.push({ span: 'd1', t: d }); out.cutoff = Math.min(out.cutoff, d + D1 - M15);
  }
  if (out.holes.length) {
    const f = out.holes[0];
    out.errors.push(`${f.span === 'h1' ? 'Uurhistorie' : 'Daghistorie'} onvolledig: ${f.span.toUpperCase()}-candle ${iso(f.t)} ontbreekt terwijl kwartiercandles er zijn (${out.holes.length} totaal). Verwerking uitgesteld; wordt opnieuw opgehaald.`);
  }
  return out;
}

// Vroegste ontbrekende H1/D1 na de meetreeksstart (voor gericht opnieuw ophalen).
export function firstHole(list, span, from, to) {
  const s = new Set(list.map(x => x.t));
  for (let t = Math.floor(from / span) * span; t + span <= to; t += span) if (!s.has(t)) return t;
  return null;
}
