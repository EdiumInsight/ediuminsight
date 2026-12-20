# Proefkaart BTC-OPT-02 | vastgelegd 2026-12-20, VÓÓR uitvoering

**Aanleiding (uit diagnose ontwikkelperiode BTC-OPT-01).** Kosten verklaren vrijwel het hele verlies. 4 van 10 trend-trades en 11 van 37 Donchian-trades werden gesloten door de verplichte weekafsluiting. Elke gedwongen sluiting kost een extra round-trip en kapt trades van ~45 uur af.

**Economische verklaring.** Een gedwongen sluiting op zondag heeft niets met de markt te maken. Het verhoogt alleen de kosten en verkort winnende trends. Een boekhoudkundige weekreset (equity op maandag 00:00 naar € 1000 schalen, positie loopt door, geen transactie) houdt de wekelijkse € 1000-rapportage in stand zonder die kosten.

**Eén wijziging.** `weekMode: 'carry'` in plaats van `'close'`. Alle andere regels gelijk aan versie 1.0.0 (dezelfde strategieën en parameters).

**Tegelijk hersteld (meetfout, geen strategiewijziging).** De kopen-en-houden-benchmark kocht en verkocht elke week opnieuw (± € 11 kosten per week). Vanaf nu koopt hij één keer en wordt hij wekelijks alleen boekhoudkundig herschaald. Dit geldt voor referentie én kandidaat, zodat de vergelijking eerlijk is.

**Voorspelling.** Lagere kosten per week en minder afgebroken trades. De netto som van trend en Donchian stijgt ten opzichte van 1.0.0 op de ontwikkelperiode.

**Perioden en eisen.** Zoals in BTC-OPT-01. Kandidaat per strategie: slaagt in validatie als netto som > 0, profit factor ≥ 1,1, kostenstress ≥ 0 en ≥ 10 trades. Alleen geslaagde strategieën gaan naar de eindtoets (één keer).

**Weerlegging.** Haalt geen strategie de validatie, dan levert doorlopen wel een betere meetmethode op, maar geen bewezen voorsprong. Versie 1.1.0 neemt carry dan over als technische verbetering, niet als winstclaim.
