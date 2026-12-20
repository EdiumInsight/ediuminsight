# Edium Insight | Bitcoin-paperbot op GitHub (24/7, gratis)

Paperbot voor BTC-futures, long en short, met maximaal 4x hefboom. Hij draait elke 5 minuten op de servers van GitHub, ook als je laptop uit staat. Koersen komen van de publieke Coinbase-marktdata; er is geen API-sleutel nodig en er worden **geen echte orders** geplaatst.

- Elke maandag 00:00 (Amsterdam) start het weekportfolio op € 1000. Een open positie loopt door met dezelfde SL en TP.
- Elke trade heeft een stop-loss én een take-profit.
- Overzicht: `https://ediuminsight.github.io/ediuminsight/`
- De toestand en rapporten staan in de branch `data` (map `data/btc/`).

## Installeren in de repository `ediuminsight`

De bot staat in de submap `btc/`, naast de Next.js-app. De app zelf wordt niet gewijzigd.

1. Verplaats de twee bestanden uit `btc/github-workflows/` naar `.github/workflows/` in de hoofdmap van de repository (map aanmaken als die er niet is). Verwijder daarna de lege map `btc/github-workflows`.
2. GitHub Desktop: commit ("BTC-paperbot toegevoegd") en **Push origin**.
3. Op github.com in de repository: **Settings > Actions > General > Workflow permissions** = **Read and write permissions** > Save.
4. **Settings > Pages > Source** = **GitHub Actions**.
5. Tabblad **Actions** > **Edium BTC bot** > **Run workflow** (actie: run). De eerste run rekent terug vanaf maandag 14 december 2026.
6. Overzicht: `https://ediuminsight.github.io/ediuminsight/` (na de eerste run van "Edium BTC overzicht").

Vanaf dan draait de bot vanzelf elke 5 minuten. GitHub start geplande runs soms 5 tot 30 minuten later; de bot verwerkt gemiste candles daarna in volgorde, dus de resultaten veranderen daardoor niet.

## Optioneel: meldingen op je telefoon (ntfy, gratis)

Installeer de ntfy-app en abonneer je op een lange, willekeurige onderwerpnaam (bijvoorbeeld `edium-btc-8k2m9q4x7p`). Voeg in **Settings > Secrets and variables > Actions** een secret `NTFY_TOPIC` toe met die naam. Je krijgt dan een bericht bij elke instap, elke gesloten trade en als de koersdata verouderd is.

## Bedienen

| Wat | Hoe |
| --- | --- |
| Kill switch (paper-posities dicht, geen nieuwe instappen) | Actions > Edium BTC bot > Run workflow > actie **stop** |
| Kill switch opheffen | Run workflow > actie **resume** |
| Bot pauzeren | Actions > Edium BTC bot > ··· > **Disable workflow** |
| Nieuwe meetreeks beginnen | Branch `data` verwijderen (Code > branches) en `EDIUM_BTC_START` in `.github/workflows/btc-bot.yml` op een recente maandag zetten |
| Spot in plaats van futures | In `btc-bot.yml`: `EDIUM_BTC_MARKET: spot` en een nieuwe meetreeks beginnen |

## Voor de ChatGPT-evaluatietaken

Openbare rapporten :

- `https://raw.githubusercontent.com/EdiumInsight/ediuminsight/data/data/btc/reports/laatste/btc-dag.json`
- `.../btc-week.json` en `.../btc-maand.json` (en `.md` voor leesbare tekst)

De controlepunten voor de taken staan in `docs/rapport.md` (sectie 8).

## Belangrijk

- **Paper, geen live.** Live futures vraagt eerst de geschiktheidstoets bij Coinbase, verificatie van kosten, funding en API-velden, en een eigen server (GitHub Actions is niet realtime en is ongeschikt voor echte orders).
- **Resultaat tot nu toe:** op twee jaar historie is geen strategie na kosten aantoonbaar winstgevend (zie `docs/onderzoek-conclusie.md`). Deze bot verzamelt nieuw, ongezien bewijs.
- **Openbaar:** iedereen met de link kan de paper-trades zien. Er staan geen sleutels of persoonsgegevens in.
- Geen financieel advies.
