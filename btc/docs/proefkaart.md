# Proefkaart BTC-OPT-01 | vastgelegd 2026-12-20 10:25, VÓÓR het bekijken van resultaten

**Doel.** Bepalen welke strategie(variant)en van de BTC-module na alle kosten een positieve verwachting hebben, en welke uitgeschakeld moeten worden. Geen garantie op toekomstig rendement.

**Referentie.** Versie btc-1.0.0 (ongewijzigd), "niet handelen" (€ 0) en kopen-en-houden per week.

**Data.** Coinbase Advanced, publieke candles BTC-EUR, opgehaald 2026-12-20 via de ingebouwde browser van de eigenaar. 1d: 1.150 (vanaf 2023-10-28), 1u: 18.233 (vanaf 2024-11-20), 15m: 70.037 (vanaf 2024-12-20). SHA-256 export (gzip): `39b57f525c0809555749ecf84898136ddcd9a86a4c558cdb990cffe788810282`. Eerste en laatste candles gecontroleerd tegen de bron.

**Perioden (volledige weken, maandag 00:00 Amsterdam).**

| Deel | Van | Tot | Gebruik |
| --- | --- | --- | --- |
| Ontwikkeling | 2024-12-23 | 2025-12-22 | varianten kiezen |
| Validatie | 2025-12-22 | 2026-06-22 | één keer per gekozen variant |
| Eindtoets | 2026-06-22 | 2026-12-14 | één keer, alleen voor varianten die validatie halen; daarna niets meer aanpassen |

**Kosten.** Basis maker 0,25% / taker 0,50% + 4 bp spread/slippage per taker-kant (EU-instapniveau). Kostenstress: maker 0,40% / taker 0,60% + 8 bp.

**Varianten (vooraf vast, totaal 72).** Per strategie (4): stop-afstand {1,5; 2; 2,5} × ATR, doel {2; 3; 4} × R, dagtrendfilter (alleen long als dagslot > EMA200 dag) {uit; aan} = 18. Geen andere parameters, geen nieuwe indicatoren in deze proef.

**Primaire maatstaf.** Som van de netto weekresultaten van het schaduwboek (€ 1000/week) na kosten. Secundair: profit factor, Sortino (dag), max. drawdown, aantal trades, weken ≥ kopen-en-houden.

**Keuzeregel (ontwikkeling).** Per strategie alleen varianten met ≥ 20 trades en profit factor ≥ 1,1. Kies de variant met de hoogste som waarvan ook het gemiddelde van de directe buren (één stap stop of doel) positief is (plateau, geen losse piek). Geen kandidaat → strategie afgewezen.

**Validatie (slaag-eisen, alle).** Netto som > 0 bij basiskosten; profit factor ≥ 1,1; netto som ≥ 0 bij kostenstress; ≥ 10 trades.

**Eindtoets.** Zelfde eisen. Uitkomst wordt gerapporteerd zoals hij is.

**Besluit.** Versie btc-1.1.0 bevat alleen strategieën die validatie én eindtoets halen; de rest wordt uitgeschakeld (niet opnieuw afgesteld). Haalt geen enkele strategie het, dan luidt de conclusie: geen aangetoonde voorsprong na kosten. De bot blijft dan in paper (meetreeks) en live is geen optie.

**Meervoudige toetsing.** 72 varianten bekeken op ontwikkeling. Een uitkomst die alleen op ontwikkeling goed is, telt niet als bewijs.

**Weerlegging.** De hypothese "deze strategie heeft een voorsprong na kosten" is weerlegd als de gekozen variant validatie of eindtoets niet haalt.
