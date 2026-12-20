# Bitcoin-module Edium Insight | kandidaat 2026-12-20, versie btc-1.2.0 (Claude, losse bouwsessie)

Opdracht van de eigenaar op 20 december 2026: voer de werkinstructie "Bitcoin-module Edium Insight" uit, zo ver als de rechten toelaten. ChatGPT blijft manager en lead designer. Dit is een afgescheiden kandidaat in `work/2026-12-20-btc/`. Er is niets geïnstalleerd, niets aan de draaiende app, FX-worker, OANDA/MT5, planning of `data/` gewijzigd, en er zijn geen orders geplaatst.

## 1. Besluit

- **Kan door naar beoordeling:** de paper-module voor BTC-EUR (engine, risico, rapporten, scherm, Coinbase-koppeling), versie btc-1.2.0 (spot en futures long/short in paper), met 35 geslaagde offline tests.
- **Winstgevendheid: niet aangetoond.** Op twee jaar echte BTC-EUR-data haalt geen strategie de vooraf vastgelegde eisen (sectie 7).
- **Tegengehouden:** installatie in de actieve app. `Claude-Edium-opdracht.md` en `governance/bouwopdracht.md` zeggen "houd crypto buiten de actieve app" en "laat verwijderde crypto-integraties buiten de actieve app". De nieuwe opdracht van de eigenaar vraagt het tegenovergestelde. Dat conflict beslist de eigenaar (met ChatGPT als manager), niet Claude.
- **Tegengehouden:** live handel. In code aanwezig achter drie sloten, maar de cyclus weigert `mode: live` in deze kandidaat.

## 2. Werkelijke toestand

| Onderdeel | Status |
| --- | --- |
| Code BTC-module | gebouwd en getest (offline, Node 22.23 in Linux-sandbox) |
| Tests | 35/35 geslaagd, zie `test-uitvoer.txt` |
| Werkelijke Coinbase-verbinding | **niet getest**: `api.coinbase.com` is vanuit de bouwomgeving geblokkeerd (HTTP 403 van de netwerkproxy). Codex moet `node edium/btc/run.mjs once` lokaal draaien |
| Backtest op echte BTC-EUR-historie | **uitgevoerd** op 2 jaar Coinbase-data, opgehaald via de ingebouwde browser van de eigenaar (sectie 7) |
| Windows-werking | niet getest (geen toegang tot een shell op de pc) |
| Geïnstalleerd / in gebruik | nee |
| Onafhankelijke beoordeling | nee; dit rapport is een zelfcontrole |

## 3. Wat er gebouwd is

- **Alleen BTC-EUR, alleen long op spot.** Shorts zijn niet gebouwd (spot kan niet short; futures vragen een apart besluit).
- **Weekportfolio:** maandag 00:00 Amsterdam € 1000, zondag 23:59:59 alles dicht tegen biedprijs + takerkosten, archief per week. Een eerste week die midweeks start, heet "deelweek".
- **Zes boeken:** officieel (champion-strategie), vier schaduwboeken (elk € 1000/week, vaste strategie) en kopen-en-houden.
- **Elke trade SL + TP verplicht.** `risk.mjs` weigert anders; de rapporten controleren dit per trade (`sl_tp_check`).
- **Risico:** 1% van weekbegin per trade, R:R ≥ 1,5 na kosten, SL tussen 0,5 en 3 × ATR, dag −3%, week −6%, pauze 24 u na 4 verliezen, 1 positie, extreme volatiliteit = geen nieuwe trades, kill switch (`run.mjs stop`).
- **Realistische simulatie:** marktorders op de open van de volgende candle + halve spread + slippage (4 bp) + taker 0,50%; limietorders alleen bij handel dóór de limiet, maker 0,25%; SL en TP in één candle → SL; koersgat onder de SL → uitstap tegen de open; break-even + werkelijke kosten na +1R, alleen verstrakken.
- **Strategiekeuze:** champion/challenger op maandag, alleen op schaduwresultaten na kosten; degradatie naar "geen handel" na 4 weken onder kopen-en-houden of 2 weken weeklimiet.
- **Coinbase:** publieke candles/product/orderboek, JWT-authenticatie (ES256 en Ed25519, getest met eigen sleutelparen), bracket-orderbody met `attached_order_configuration.trigger_bracket_gtc`, preview vóór elke live order, controle `key_permissions` (stop bij transfer-recht), idempotente `client_order_id`.
- **Rapportage:** dag/week/maand in JSON + Markdown, alleen-lezen API op 127.0.0.1:4319, Nederlands overzichtsscherm (schermafbeeldingen in `bewijs/`, fictieve data).

## 4. Bevindingen die het plan veranderen

**B1 – Kosten maken korte tijdframes kansloos (bewijs uit eigen data).** `data/coinbase/training-v1.sqlite` (7–14 dec 2026, vorige crypto-proef, 5m/15m): BTC-EUR 275 trades, 12 winnaars, netto −€ 2.503,89, waarvan € 2.219,53 kosten (0,6% per kant). Bruto (vóór kosten) was het ongeveer −€ 284. Conclusie: zonder kostenfilter en met korte tijdframes verdwijnt elk voordeel. De nieuwe module werkt op 1u/4u, met limietorders waar mogelijk en een harde R:R-toets na kosten.

**B2 – Startparameters uit de werkinstructie halen de eigen R:R-eis niet.** Met SL 2 × ATR en TP 3 × ATR (trend) is het netto R:R na kosten ongeveer 1,0 bij een 4u-ATR van circa 1,2%. Elk signaal zou geweigerd worden. Aangepast in versie 1.0.0: trend TP 5 × ATR (2,5R bruto), Donchian en volatiliteitsuitbraak TP 3R, en stops begrensd op 0,5–2,5 × ATR. Mean reversion blijft met het Bollinger-midden als doel en wordt daardoor vaak geweigerd; dat is bewust.

**B3 – Wisselregel "30 trades in 8 weken" is onhaalbaar.** De strategieën zijn selectief: Donchian haalde 16 trades in 25 synthetische weken. Venster aangepast naar 26 weken, minimum 30 trades blijft. Gevolg: de eerste echte wissel kan pas na maanden. De startchampion (trend) is gekozen zonder bewijs en staat zo in het logboek.

**B4 – Een bug gevonden en opgelost tijdens het testen.** De break-even-stop rekende met makerkosten bij instap, ook na een marktorder. Een "break-even"-uitstap verloor daardoor ongeveer € 3. Nu worden de werkelijke instapkosten gebruikt; de regressietest dekt dit.

## 5. Proeven (gesimuleerd, fictieve data)

| Scenario | Verwacht | Waargenomen |
| --- | --- | --- |
| Signaal zonder SL of TP | geweigerd | geweigerd |
| SL en TP in dezelfde candle | SL, verlies | SL, verlies |
| Koersgat onder de SL | uitstap tegen open, verlies > gepland | ja |
| Limiet alleen aangeraakt | geen fill, vervalt na 2 candles | ja |
| Weekovergang met open positie | sluiten, archief, € 1000 nieuw | ja |
| Dagverlieslimiet | nieuwe instap geweigerd | ja |
| Kill switch (STOP-bestand) | posities dicht, instappen geblokkeerd | ja |
| Runner in stukken vs. in één keer | identieke trades en weken | identiek |
| Strategieën met en zonder toekomstige candles | zelfde beslissing | zelfde |
| Live zonder sloten | geen order, geen API-aanroep | ja |
| Sleutel met transfer-recht | stoppen | ja |
| Live met sloten | precies één preview + één order | ja |
| Verouderde koersdata (3 u) | gemeld, instappen geblokkeerd | gemeld |
| Scherm bij stilgevallen runner | rode melding, client-side veroudering | ja (zie bewijs) |
| Scherm 1366 × 768 op 100% en 125% | leesbaar, belangrijkste bovenaan | ja na aanpassing indeling |

## 6. Rendement en risico

| Omgeving | Nettoresultaat | Bewijsstatus |
| --- | --- | --- |
| BTC paper (deze module) | onbekend: nog niet live in paper gedraaid | 0 van minimaal 12 weken |
| Historische toets BTC-EUR (ontwikkeling, 51 weken, 1.1.0) | trend −€ 3,65; donchian −€ 72,01; squeeze −€ 56,48; meanrev € 0 | afgewezen volgens proefkaart |
| Historische toets BTC-EUR (validatie, 25 weken, 1.1.0) | trend € 0 (geen trades); donchian −€ 45,35; meanrev −€ 9,99; squeeze € 0 | afgewezen |
| Kopen-en-houden (gecorrigeerd) | ontwikkeling −€ 129,81; validatie −€ 256,70 | referentie |
| Vorige crypto-proef (5m/15m) | −€ 2.503,89 op 275 trades | afgewezen (B1) |

Go-live-criteria uit de werkinstructie blijven gelden (minstens 12 weken paper, 60 trades, PF ≥ 1,3, drawdown < 15%, beter dan kopen-en-houden). Ook dan geldt de projectregel: een geslaagde proef geeft geen toestemming voor live.

## 7. Optimalisatie op echte data (BTC-OPT-01 en -02)

Data: 2 jaar BTC-EUR-candles van Coinbase (15m/1u/dag), opgehaald via de ingebouwde browser op de pc van de eigenaar, omdat de bouwomgeving Coinbase niet mag bereiken. Controlesom vastgelegd. Proefkaarten vooraf vastgelegd in `research/optimalisatie/`. De periode is opgesplitst in ontwikkeling (51 weken), validatie (25 weken) en eindtoets (25 weken, niet geopend).

- **BTC-OPT-01 (72 varianten van stop, doel en dagtrendfilter):** geen enkele variant haalt ≥ 20 trades met PF ≥ 1,1. Alle strategieën afgewezen; validatie en eindtoets niet gebruikt.
- **Diagnose:** kosten ≈ hele verlies (≈ 0,3R per trade); een derde van de trades werd door de zondagse sluiting afgebroken; de benchmark betaalde ten onrechte elke week kosten.
- **BTC-OPT-02 (weekreset zonder sluiten):** verbetert alle betrokken strategieën in de ontwikkeling, maar geen strategie haalt de validatie.
- **Doorgevoerd in btc-1.1.0:** weekreset zonder sluiten, gecorrigeerde benchmark, Donchian uitgesloten als champion (schaduw blijft meten), break-even-bug hersteld.
- **BTC-OPT-03 (futures long én short, max. 4x, eindtoets eenmalig geopend):** geen strategie slaagt. Trend +€ 17,43 (PF 1,29, ook positief onder kostenstress) maar 7 trades; squeeze −€ 178,75 en donchian −€ 56,60 uitgesloten. Hefboom gemiddeld 0,7–1,7x, max. 4,0x; geen liquidaties.
- **Doorgevoerd in btc-1.2.0:** futures-modus in paper (long/short, funding, liquidatiecontrole, hele contracten, 4x-grens), futures-orderopbouw met bracket (live geblokkeerd).
- **Niet gedaan, bewust:** verder afstellen op dezelfde data. Volgende bewijs komt uit nieuwe paperweken en één nieuwe, vooraf vastgelegde hypothese (voorstel BTC-OPT-03: langzame dagtrend met bredere stops). Details: `research/optimalisatie/conclusie.md`.

## 8. Overdracht

**Rol:** losse bouwsessie Claude, geen formele cyclusrol. **Versie:** btc-1.2.0, hashes in `manifest.json`.

Voor Codex (lokaal, in deze map):

1. `node --test test/btc.test.mjs` op Windows → verwacht 35/35.
2. `node edium/btc/run.mjs once` → verwacht "ok | … candles"; controleer `data/btc/status.json` (`dataStale: false`, `productStatus: online`).
3. `node research/optimalisatie/opt02.mjs val` → reproduceert de validatie van sectie 7. De eindtoetsperiode niet openen zonder nieuwe, vooraf vastgelegde proefkaart.
4. `node edium/btc/server.mjs` en open `http://127.0.0.1:4319/`; vergelijk met `bewijs/`.
5. Onafhankelijke beoordeling van exact deze versie vóór installatie (installatieplan in `README.md`).

**Beslissingen die bij de eigenaar liggen:**

- Mag crypto weer in de actieve app (governance-regel intrekken), of blijft de BTC-module een losse app naast Edium Insight?
- Akkoord met de afwijkingen B2 en B3 van de werkinstructie, en met de wijzigingen van versie 1.1.0 (sectie 7)?
- Laat ChatGPT als manager beslissen welke modus in paper meet (spot of futures; niet beide in één meetreeks) en of er een nieuwe hypothese komt. Alle drie de historische perioden zijn nu gebruikt; nieuw bewijs komt alleen uit nieuwe paperweken.
- Live futures: eerst de geschiktheidstoets bij Coinbase, verificatie van kosten, funding en API-velden, en een expliciet besluit.
- `API Coinbase.txt` staat in de projectmap. Verplaats een eventuele sleutel naar omgevingsvariabelen of de Windows-referentiekluis.

**Tekst voor de ChatGPT-evaluatietaken** (te plakken in dag-, week- en maandtaak):

> Beoordeel naast FX ook de BTC-paper-module. Bron: `work/2026-12-20-btc/data/btc/reports/laatste/btc-dag.json` (en btc-week, btc-maand), sectie `btc`. Controleer: (1) `sl_tp_check.all_have_sl_tp` is true; (2) resultaat na kosten versus `benchmark_buy_hold`; (3) `max_dd_pct` en `risk_events`; (4) `incidents` en `data_gaps_total`; (5) bij een strategiewissel of de wisselregel in `strategy.last_change.log` gevolgd is. Meld afwijkingen bovenaan met een concrete aanbeveling. Noem een week met winst maar slechter dan kopen-en-houden een onderprestatie. Houd BTC-cijfers gescheiden van FX-cijfers.
