# Proefkaart BTC-OPT-03 | futures long én short | vastgelegd 2026-12-20, VÓÓR uitvoering

**Vraag van de eigenaar.** Met de bot futures verhandelen, long en short, met een gezonde hefboom van 2x–4x, om in beide richtingen van trends te profiteren.

**Instrument (bron: Coinbase).** Perpetual-style futures BTC (nano, 0,01 BTC per contract, product `BIP-20DEC30-CDE`), hourly funding, voor EER-klanten na geschiktheidstoets. Contract in USD; de rekening in EUR.

**Simulatie (aannames, deels te verifiëren).**
- Koers: BTC-EUR-spotcandles van Coinbase als benadering van de futureskoers in EUR. ⚠️ Basis (futures vs. spot) en EUR/USD-effect worden niet gemodelleerd.
- Kosten basis: 0,05% per kant (maker en taker) + 4 bp slippage bij taker. ⚠️ "Vanaf 0,02%" is gepubliceerd; het eigen tarief is onbekend.
- Kostenstress: 0,10% per kant + 8 bp slippage.
- Funding: conservatief, beide richtingen BETALEN 0,01% per 8 uur (0,00125% per uur) over de positiewaarde. Kostenstress: 0,03% per 8 uur.
- Contractgrootte 0,01 BTC; positie in hele contracten.
- Liquidatie: onderhoudsmarge 5% van de positiewaarde ⚠️. Bij ≤ 4x hefboom ligt die ver buiten de stops, maar wordt elk candle gecontroleerd (koersgaten).
- Weekreset: boekhoudkundig (carry), zoals versie 1.1.0.

**Risico en hefboom (vooraf vast).** Risico per trade 2% van weekbegin (€ 20). Positie = risico / (stopafstand + kosten), afgerond naar beneden op hele contracten, met een harde bovengrens van 4x de equity. Minder dan 1 contract → geen trade. Elke trade heeft een SL en een TP.

**Strategieën.** Versie 1.1.0, met daarnaast symmetrische short-regels:
- trend: dagslot < EMA200 dag, EMA20 kruist onder EMA50 (4u);
- donchian: 4u-slot onder 20-candle-laag, volume boven gemiddelde;
- meanrev: zijwaarts, RSI > 70 en slot boven bovenste band;
- squeeze: na lage volatiliteit slot onder de onderste band.

Geen andere parameters gewijzigd.

**Belangrijke beperking: achteraf-wijsheid.** BTC-EUR daalde in ontwikkeling en validatie sterk. Short-regels zien er daar vrijwel zeker beter uit. Daarom telt alleen de **eindtoets** (2026-06-22 t/m 2026-12-13, nog nooit geopend) als bewijs. Ontwikkeling en validatie worden wel gerapporteerd, maar alleen als achtergrond.

**Volgorde.** (1) ontwikkeling en validatie draaien als achtergrond; (2) eindtoets één keer draaien voor alle vier strategieën in de futures-modus; (3) uitkomst rapporteren zoals hij is.

**Slaag-eisen eindtoets (per strategie, alle).** Netto som > 0 bij basiskosten, profit factor ≥ 1,1, netto som ≥ 0 bij kostenstress, ≥ 10 trades, geen liquidatie.

**Besluit.** Slagen: kandidaat voor paper in futures-modus (geen live). Niet slagen: futures-modus blijft beschikbaar voor paper-metingen, maar zonder winstclaim.
