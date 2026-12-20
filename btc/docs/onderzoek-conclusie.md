# BTC-optimalisatie 2026-12-20 | conclusie

**Kort.** Op twee jaar echte BTC-EUR-data (Coinbase, 15m/1u/dag) heeft geen van de vier strategieën na kosten een aangetoonde voorsprong. Dat geldt in 72 vooraf vastgelegde varianten (ontwikkeling) en in een onafhankelijke validatieperiode. De eindtoets (2026-06-22 t/m 2026-12-13) is bewust niet geopend en blijft beschikbaar voor een volgende, vooraf vastgelegde hypothese.

## Wat de data laat zien

| Bevinding | Bewijs | Gevolg |
| --- | --- | --- |
| Kosten verklaren vrijwel het hele verlies | Donchian ontwikkeling: bruto −€ 4, kosten € 115. Trend: bruto +€ 12, kosten € 26. Kosten ≈ 0,3R per trade | Alleen trades met een veel grotere beweging dan de kosten zijn zinvol |
| Gedwongen weekafsluiting kost geld | 4/10 trend- en 11/37 Donchian-trades eindigden op zondag | Versie 1.1.0: boekhoudkundige weekreset, positie loopt door. Effect ontwikkeling: trend −€ 14,55 → −€ 3,65; Donchian −€ 118,88 → −€ 72,01 |
| Benchmark was te pessimistisch (meetfout 1.0.0) | Wekelijkse aan- en verkoop kostte ± € 11/week. Kopen-en-houden ontwikkeling: −€ 670 (fout) → −€ 130 (juist) | Hersteld. In 1.0.0 leek de bot ten onrechte veel beter dan kopen-en-houden |
| Donchian verliest in beide perioden | Ontwikkeling −€ 72 (carry), validatie −€ 45, kostenstress −€ 67 | Uitgesloten als officiële strategie; schaduwboek blijft meten |
| Trend handelt weinig en niet in dalende markten | 10 trades in 51 weken; 0 in de validatie (dagtrend omlaag, kopen-en-houden −€ 257) | Beschermt kapitaal in een dalende markt, maar te weinig trades om een voorsprong te bewijzen |
| Doelen van 2R halen nooit de R:R-eis na kosten | Alle tp2-varianten: 0 trades | Bevestigt het kostenmodel; geen wijziging |

## Wat er veranderd is (versie btc-1.1.0)

1. `weekMode: 'carry'`: geen gedwongen sluiting op zondag, maandag een boekhoudkundige reset naar € 1000 (BTC-OPT-02).
2. Benchmark kopen-en-houden: één aankoop, geen wekelijkse kosten (meetfout hersteld).
3. Donchian uitgesloten van champion (`excludedFromChampion`).
4. Break-even-stop rekent met werkelijke instapkosten (bug uit de bouwfase).
5. Tests: 29/29 (3 nieuwe voor 1.1.0).

## Wat dit níét is

- Geen bewijs van winstgevendheid. Er is geen enkele strategie die de vooraf vastgelegde eisen haalt.
- Geen reden om parameters verder af te stellen op dezelfde data. Dat zou de validatieperiode opgebruiken en tot overfitting leiden.

## Volgende stap met de hoogste waarde

1. **Paper laten draaien met 1.1.0** (`node edium/btc/run.mjs loop`). Elke nieuwe week is ongeziene data. Beslismoment: na 12 volle weken, of eerder bij 30 gesloten trades in de schaduwboeken.
2. **Eén nieuwe hypothese vooraf vastleggen (voorstel BTC-OPT-03, aan ChatGPT als manager):** een langzame trendstrategie op dagbasis, die de kostenverhouding verlaagt door bredere stops (kosten ≈ 0,1R in plaats van 0,3R). Toetsen op de ongeopende eindtoetsperiode plus nieuwe paperweken.
3. **Realistisch verwachtingsmanagement:** met € 1000 per week en EU-kosten van 0,25–0,50% is een winstgevende BTC-bot op korte termijn niet aangetoond. Het waardevolste gedrag tot nu toe: niet handelen in een dalende markt.

## BTC-OPT-03: futures long én short (2026-12-20)

Vooraf vastgelegd (`proefkaart-03.md`): perpetual-style futures (0,01 BTC per contract), long en short, 2% risico per trade, harde grens 4x hefboom, kosten 0,05% per kant + slippage, funding 0,01%/8 u (beide richtingen betalen), weekreset zonder sluiten. Alleen de nog niet geopende **eindtoets** (2026-06-22 t/m 2026-12-13) telt als bewijs.

| Strategie | Ontwikkeling (achtergrond) | Validatie (achtergrond) | **Eindtoets** | Eindtoets kostenstress | Oordeel |
| --- | --- | --- | --- | --- | --- |
| trend | +€ 75,47 (8 tr.) | −€ 9,62 (7 tr.) | **+€ 17,43** (7 tr., PF 1,29) | +€ 5,36 | afgewezen: < 10 trades |
| meanrev | +€ 35,30 | −€ 66,70 | **+€ 6,32** (14 tr., PF 1,06) | −€ 13,30 | afgewezen |
| donchian | −€ 14,67 | −€ 14,67 | **−€ 56,60** | −€ 89,79 | afgewezen, uitgesloten |
| squeeze | −€ 185,27 | +€ 67,10 | **−€ 178,75** | −€ 162,35 | afgewezen, uitgesloten |
| kopen-en-houden spot | −€ 121,10 | −€ 247,86 | −€ 202,14 | – | referentie |

**Wat dit betekent.**
- Short gaan heeft de strategieën in deze periode niet structureel winstgevend gemaakt, ondanks een dalende markt en veel lagere kosten dan spot.
- Hefboom in de praktijk: gemiddeld 0,7–1,7x, maximaal 4,0x. Met 2% risico per trade bepaalt de stopafstand de positie; de 4x-grens bindt alleen bij krappe stops. Geen liquidaties.
- Trend is de enige strategie die in de eindtoets ook onder kostenstress positief is, maar 7 trades is te weinig bewijs.

**Doorgevoerd.** Futures-modus in paper (`EDIUM_BTC_MARKET=futures`), long en short, max. 4x, funding en liquidatiecontrole, orderopbouw voor CDE-futures met bracket (live geblokkeerd). Donchian en squeeze uitgesloten als officiële strategie in futures-modus.

## Reproduceren

```powershell
Set-Location -LiteralPath 'C:/Users/RVM/Documents/ChatGPT/Trade Bot/work/2026-12-20-btc'
node research/optimalisatie/opt.mjs dev      # BTC-OPT-01 ontwikkeling (± 2 min)
node research/optimalisatie/diag.mjs         # diagnose kosten en uitstapredenen
node research/optimalisatie/opt02.mjs dev    # BTC-OPT-02 ontwikkeling
node research/optimalisatie/opt02.mjs val    # BTC-OPT-02 validatie
node research/optimalisatie/opt03.mjs bg     # BTC-OPT-03 achtergrond (futures)
# opt03.mjs final is eenmalig uitgevoerd en weigert herhaling (opt03-eindtoets.json bestaat)
```

Data: `edium-btc-eur-candles-2026-12-20.txt.gz` (SHA-256 `39b57f52…10282`), wordt automatisch gebruikt.
