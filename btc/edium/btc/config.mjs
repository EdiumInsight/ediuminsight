// Edium Insight | Bitcoin-module (kandidaat 2026-12-20)
// Alle instellingen op één plek. Bedragen in EUR, fracties als decimaal (0.01 = 1%).
// Waarden met "voorstel" zijn ontwerpkeuzes, geen bewezen instellingen.

export const config = Object.freeze({
  version: 'btc-1.3.3',
  product: 'BTC-EUR',            // enige toegestane markt
  mode: 'paper',                 // 'paper' | 'live' (live vereist drie sloten, zie live-broker.mjs)
  tz: 'Europe/Amsterdam',
  weekCapital: 1000,             // EUR, elke maandag 00:00 Amsterdam
  weekMode: 'carry',             // 1.1.0: boekhoudkundige reset, positie loopt door (BTC-OPT-02). 'close' = gedrag 1.0.0

  // Kosten Coinbase Advanced, EU-instapniveau sinds 16-09-2026 (bron: securities.io / primexbt.com)
  fees: Object.freeze({ maker: 0.0025, taker: 0.005 }),
  // Simulatie: halve spread + slippage per kant bij taker-fills, in basispunten
  slippageBps: 3,
  halfSpreadBps: 1,

  // Product (wordt bij live gebruik overschreven door GET /products/BTC-EUR)
  baseIncrement: 1e-8,
  quoteIncrement: 0.01,
  baseMinSize: 1e-6,

  // Risico (voorstel)
  risk: Object.freeze({
    perTrade: 0.01,              // 1% van weekbegin
    dayLoss: 0.03,
    weekLoss: 0.06,
    lossStreak: 4,
    streakPauseMs: 24 * 3600e3,
    minRewardRisk: 1.5,          // na kosten
    minStopAtr: 0.5,
    maxStopAtr: 3,
    maxOpen: 1,
    maxDataAgeMs: 10 * 60e3,     // signaalcontrole binnen de engine; de runner kijkt of er een 15m-candle ontbreekt
    extremeVolPct: 0.9,          // ATR-percentiel waarboven geen nieuwe trades
    breakEvenAtR: 1,             // SL naar break-even + kosten na +1R
  }),

  // Tijdframes in ms
  bar: Object.freeze({ m15: 15 * 60e3, h1: 3600e3, h4: 4 * 3600e3, d1: 24 * 3600e3 }),
  limitEntryValidBars: 2,        // limiet-instap vervalt na 2 x 15 min

  // Strategiekeuze (voorstel, werkinstructie §Strategieën)
  selection: Object.freeze({
    windowWeeks: 26,             // werkinstructie zei 8; onhaalbaar bij ~1 trade/week per strategie (zie rapport)
    minTrades: 30,
    minProfitFactor: 1.2,
    maxDrawdownRatio: 1.2,
    minShadowWeeks: 4,
    degradeWeeks: 4,
  }),
  initialChampion: 'trend',
  // Uitgesloten van champion: twee onafhankelijke perioden negatief na kosten (BTC-OPT-01 en -02).
  // Het schaduwboek blijft meten; heropnemen alleen via een nieuwe, vooraf vastgelegde proef.
  excludedFromChampion: Object.freeze(['donchian']),
});

// Futures-profiel (BTC-OPT-03). Koersen: BTC-EUR-spot als benadering. Aannames met ⚠️ zijn te verifiëren in het eigen account.
export function futuresConfig(c = config) {
  return Object.freeze({
    ...c,
    market: 'futures',
    allowShort: true,
    futuresProduct: 'BIP-20DEC30-CDE',     // nano BTC perpetual-style, 0,01 BTC per contract
    fees: Object.freeze({ maker: 0.0005, taker: 0.0005 }),   // ⚠️ gepubliceerd "vanaf 0,02%"
    slippageBps: 3, halfSpreadBps: 1,
    baseIncrement: 0.01, baseMinSize: 0.01, // hele contracten
    risk: Object.freeze({ ...c.risk, perTrade: 0.02 }),
    futures: Object.freeze({ maxLeverage: 4, fundingPerHour: 0.0001 / 8, maintenance: 0.05 }), // ⚠️ funding en onderhoudsmarge aangenomen
    // BTC-OPT-03 eindtoets: squeeze −€ 179 en donchian −€ 57 → uitgesloten. Trend en meanrev: onvoldoende bewijs, blijven meten.
    excludedFromChampion: Object.freeze(['donchian', 'squeeze']),
  });
}

export function assertConfig(c = config) {
  const errors = [];
  if (c.product !== 'BTC-EUR') errors.push('product moet BTC-EUR zijn');
  if (!['paper', 'live'].includes(c.mode)) errors.push('mode moet paper of live zijn');
  if (!(c.weekCapital > 0)) errors.push('weekCapital moet positief zijn');
  if (!(c.fees.maker >= 0 && c.fees.taker >= c.fees.maker && c.fees.taker < 0.05)) errors.push('kosten ongeldig');
  if (!(c.risk.perTrade > 0 && c.risk.perTrade <= 0.02)) errors.push('risico per trade moet tussen 0 en 2% liggen');
  if (c.market === 'futures' && !(c.futures?.maxLeverage > 0 && c.futures.maxLeverage <= 4)) errors.push('hefboom futures maximaal 4x');
  if (!(c.risk.minRewardRisk >= 1)) errors.push('minimale R:R moet minstens 1 zijn');
  if (errors.length) throw new Error('Ongeldige BTC-configuratie: ' + errors.join('; '));
  return c;
}
