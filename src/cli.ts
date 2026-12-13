// Opdrachtregel voor de weekflow. Gebruik: npm run ah -- <opdracht> [opties]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { productPrijzen, zoekProducten } from "./ah/index.js";
import { PLUS_WINKEL, zoekPlus, type PlusProductPrijs } from "./plus/index.js";
import type { Artikel, Week } from "./data/schema.js";
import {
  ROOT,
  WEKEN,
  alleWeken,
  bewaarPlusProducten,
  bewaarProducten,
  bewaarVoorraad,
  bewaarWeek,
  laadArtikelen,
  laadPlusProducten,
  laadProducten,
  laadRecepten,
  laadVoorraad,
  leesCache,
  schrijfCache,
  volgendeMaandag,
} from "./data/store.js";
import { formatEenheidsprijs, formatEuro, formatHoeveelheid, inhoudVanProduct, parseHoeveelheid } from "./domain/eenheden.js";
import { regulierePrijs } from "./domain/prijs.js";
import { parseHandmatig, verschilMetStandaard, vergelijk } from "./domain/vergelijk.js";
import { renderReceptenMd } from "./render/recepten-md.js";
import { renderWeekMd } from "./render/week-md.js";
import { renderPlusLijst } from "./render/plus-lijst.js";
import { STANDAARD_LIJST, vergelijkStandaardlijst } from "./standaardlijst.js";
import { scriptAlleLijsten, scriptLeesLijst, scriptLeesMand, scriptMaakLijst, scriptVulMand } from "./web/scripts.js";
import {
  bonusKandidaten,
  bonusUitCache,
  haalPlusPrijzen,
  haalPrijzen,
  huidigeWeek,
  maakAdvies,
  menuVoorstel,
  kandidatenVoor,
  periodeVan,
  plusKaart,
  plusKandidaten,
  plusKandidatenVoor,
  prijsKaart,
  plusMomentVan,
  registreerPlusProducten,
  registreerProducten,
  rondWeekAf,
  verwachteVoorraad,
  verwerkTelling,
  vorigeWeek,
} from "./week.js";

const program = new Command().name("ah").description("AH-boodschappenbesteller");
const leverOptie = ["--levering <datum>", "bezorgdatum (YYYY-MM-DD), standaard volgende maandag"] as const;
const week = (o: { levering?: string }) => huidigeWeek(o.levering ?? volgendeMaandag());
const json = (x: unknown) => console.log(JSON.stringify(x, null, 2));

/** "artikel=waarde" paren; waarde mag een eenheid hebben ("1,5 l", "300 g"). */
function paren(lijst: string[], artikelen: Map<string, Artikel>): Record<string, number> {
  const uit: Record<string, number> = {};
  for (const p of lijst) {
    const [id, waarde] = p.split("=");
    if (!id || waarde === undefined) throw new Error(`Verwacht artikel=hoeveelheid, kreeg "${p}"`);
    const a = artikelen.get(id);
    if (!a) throw new Error(`Onbekend artikel "${id}"`);
    const getal = Number(waarde.replace(",", "."));
    if (!Number.isNaN(getal)) uit[id] = getal;
    else {
      const h = parseHoeveelheid(waarde);
      if (!h || h.eenheid !== a.eenheid) throw new Error(`Kan "${waarde}" niet lezen als ${a.eenheid} voor ${id}`);
      uit[id] = h.waarde;
    }
  }
  return uit;
}

program
  .command("status")
  .description("Overzicht: aantal recepten, artikelen en de stand van deze week")
  .option(...leverOptie)
  .action((o) => {
    const w = week(o);
    const vorige = vorigeWeek(w.week);
    json({
      recepten: laadRecepten().length,
      artikelen: laadArtikelen().length,
      voorraadGeteld: laadVoorraad().geteld,
      week: { week: w.week, leverdatum: w.leverdatum, status: w.status, menu: w.menu.length, bestelregels: w.bestelling.length },
      vorigeWeek: vorige ? { week: vorige.week, status: vorige.status, ontvangenIngevuld: !!vorige.ontvangen, gekooktIngevuld: vorige.menu.every((m) => m.gekookt !== undefined) } : null,
    });
  });

program
  .command("prijzen")
  .description("Haal AH-prijzen en bonus op voor de bezorgweek, en PLUS-prijzen en acties voor de zondag ervoor")
  .option("--zonder-plus", "PLUS overslaan")
  .option(...leverOptie)
  .action(async (o) => {
    const w = week(o);
    const periode = await periodeVan(w);
    const r = await haalPrijzen(periode, w.persoonlijkeBonus.map((p) => p.productId));
    bewaarWeek(w);
    console.log(`AH-bonusweek ${periode.start} t/m ${periode.eind}: ${r.prijzen} productprijzen, ${r.bonus} bonusproducten.`);
    if (o.zonderPlus) return;
    try {
      const p = await haalPlusPrijzen(w);
      console.log(`PLUS-actieweek ${p.periode.start} t/m ${p.periode.eind} (${PLUS_WINKEL.naam}): ${p.prijzen} producten gevonden.`);
      if (p.ontbrekend.length) console.log(`PLUS-producten niet gevonden: ${p.ontbrekend.join("; ")}`);
    } catch (e) {
      console.log(`PLUS-prijzen ophalen mislukt (${e instanceof Error ? e.message : e}). Het advies rekent dan alleen met AH.`);
    }
  });

program
  .command("zoek <term...>")
  .description("Zoek AH-producten met prijs per eenheid")
  .option("-n, --aantal <n>", "aantal resultaten", "10")
  .action(async (term: string[], o) => {
    for (const p of await zoekProducten(term.join(" "), Number(o.aantal))) {
      const inhoud = inhoudVanProduct(p.verpakking, null);
      const prijs = p.nu ?? p.prijs;
      const per = inhoud ? formatEenheidsprijs(prijs / inhoud.waarde, inhoud.eenheid) : (p.eenheidsprijsTekst ?? "");
      console.log(`${p.productId}\t${formatEuro(prijs)}\t${per}\t${p.verpakking}\t${p.titel}${p.actieOmschrijving ? `\t[${p.actieOmschrijving}]` : ""}`);
    }
  });

program
  .command("product <ids...>")
  .description("Voeg producten toe aan producten.json of werk ze bij; --inhoud zet de inhoud per verpakking handmatig")
  .option("--inhoud <hoeveelheid>", 'bijv. "1 l", "3000 ml", "40 stuks"')
  .option(...leverOptie)
  .action(async (ids: string[], o) => {
    const periode = await periodeVan(week(o));
    const prijzen = await productPrijzen(ids.map(Number), periode);
    const producten = registreerProducten(prijzen.values());
    for (const id of ids) {
      const p = producten[id];
      if (!p) {
        console.log(`${id}: niet gevonden`);
        continue;
      }
      if (o.inhoud) {
        const h = parseHoeveelheid(o.inhoud);
        if (!h) throw new Error(`Kan inhoud "${o.inhoud}" niet lezen`);
        p.inhoud = h;
        p.inhoudHandmatig = true;
      }
      const pr = prijzen.get(Number(id));
      const per = p.inhoud && pr ? formatEenheidsprijs(regulierePrijs(pr) / p.inhoud.waarde, p.inhoud.eenheid) : "inhoud onbekend";
      console.log(`${id}\t${p.titel}\t${p.verpakking}\t${p.inhoud ? formatHoeveelheid(p.inhoud.waarde, p.inhoud.eenheid) : "?"}\t${pr ? formatEuro(regulierePrijs(pr)) : "?"}\t${per}${pr?.actieOmschrijving ? `\t[${pr.actieOmschrijving}]` : ""}`);
    }
    bewaarProducten(producten);
  });

program
  .command("kandidaten")
  .description("Bonusproducten die mogelijk een vervanger zijn (beoordeel: zelfde product, ander merk?)")
  .option(...leverOptie)
  .action(async (o) => {
    const periode = await periodeVan(week(o));
    for (const { artikel, producten } of bonusKandidaten(periode)) {
      console.log(`\n${artikel.id} (${artikel.naam}):`);
      for (const p of producten) console.log(`  ${p.productId}\t${formatEuro(p.nu ?? p.prijs)}\t${p.verpakking}\t${p.titel}\t[${p.actieOmschrijving ?? ""}]`);
    }
  });

program
  .command("bonus <term...>")
  .description("Zoek in de bonus van de bezorgweek")
  .option(...leverOptie)
  .action(async (term: string[], o) => {
    const periode = await periodeVan(week(o));
    const woorden = term.map((t) => t.toLowerCase());
    for (const p of bonusUitCache(periode).filter((b) => woorden.every((w) => b.titel.toLowerCase().includes(w)))) {
      console.log(`${p.productId}\t${formatEuro(p.nu ?? p.prijs)}\t${p.verpakking}\t${p.titel}\t[${p.actieOmschrijving ?? ""}]`);
    }
  });

program
  .command("vergelijk [artikel]")
  .description("Vergelijk de producten van een artikel (AH en PLUS) per eenheid, normaal en met actie. Zonder artikel: waar is deze week iets goedkopers dan het standaardproduct?")
  .option("--handmatig <product...>", 'extra product om mee te vergelijken: "naam=prijs/inhoud", bijv. "Olav\'s=5,95/200 g"')
  .option(...leverOptie)
  .action(async (artikelId: string | undefined, o) => {
    const w = week(o);
    const kaart = prijsKaart(await periodeVan(w), w);
    const pk = plusKaart(w);
    const producten = laadProducten();
    const plusProducten = laadPlusProducten();
    const artikelen = laadArtikelen();
    const meldingen: string[] = [];
    const regelsVan = (a: Artikel, handmatig: string[] = []) =>
      vergelijk(
        [...kandidatenVoor(a, kaart, producten, meldingen), ...(pk ? plusKandidatenVoor(a, pk, plusProducten, meldingen) : [])],
        a.producten[0] ?? null,
        handmatig.map((h) => parseHandmatig(h, a.eenheid)),
      );
    const pct = (n: number | null) => (n === null ? "" : n === 0 ? "=" : n > 0 ? `${n}% goedkoper` : `${-n}% duurder`);
    if (artikelId) {
      const a = artikelen.find((x) => x.id === artikelId);
      if (!a) throw new Error(`Onbekend artikel "${artikelId}"`);
      const regels = regelsVan(a, o.handmatig ?? []);
      console.log(`${a.naam} (vergeleken met de normale prijs van het standaardproduct):`);
      regels.forEach((r, i) => {
        const nu = r.echteBonus ? `nu ${formatEenheidsprijs(r.nuPerEenheid, a.eenheid)} [${r.actie}]` : r.actie ? `[${r.actie}, geen weekbonus]` : "";
        console.log(
          [
            i === 0 ? "★" : " ",
            r.winkel.toUpperCase(),
            r.productId ?? "-",
            r.titel,
            formatHoeveelheid(r.inhoud, a.eenheid),
            `${formatEuro(r.normaal)} = ${formatEenheidsprijs(r.normaalPerEenheid, a.eenheid)}`,
            nu,
            pct(verschilMetStandaard(r, regels)),
            r.standaard ? "(standaard)" : "",
          ].join("\t"),
        );
      });
    } else {
      for (const a of artikelen) {
        if (a.producten.length + a.plus.length < 2) continue;
        const regels = regelsVan(a);
        const winnaar = regels[0];
        if (!winnaar || winnaar.standaard) continue;
        console.log(`${a.id}\t${winnaar.winkel.toUpperCase()} ${winnaar.titel} ${formatHoeveelheid(winnaar.inhoud, a.eenheid)}\t${formatEenheidsprijs(winnaar.nuPerEenheid, a.eenheid)}\t${pct(verschilMetStandaard(winnaar, regels))}${winnaar.actie ? `\t[${winnaar.actie}]` : ""}`);
      }
    }
    for (const m of new Set(meldingen)) console.log(`! ${m}`);
  });

// ---------- PLUS ----------

/** Zoekresultaten van `plus-zoek` en `prijzen`, om met `plus-product` vast te leggen. */
function bekendePlusPrijzen(w: Week): Map<number, PlusProductPrijs> {
  const { periode } = plusMomentVan(w);
  const lijst = [...(leesCache<PlusProductPrijs[]>("plus-laatst-gezocht.json") ?? []), ...(leesCache<PlusProductPrijs[]>(`plus-prijzen-${periode.start}.json`) ?? [])];
  return new Map(lijst.map((p) => [p.productId, p]));
}

function plusRegel(p: PlusProductPrijs, eenheid?: Artikel["eenheid"]): string {
  const inhoud = inhoudVanProduct(p.verpakking, null);
  const stuk = p.nu ?? p.prijs;
  const per = inhoud && (!eenheid || inhoud.eenheid === eenheid) ? formatEenheidsprijs(stuk / inhoud.waarde, inhoud.eenheid) : "inhoud?";
  return `${p.productId}\t${formatEuro(stuk)}\t${per}\t${p.verpakking}\t${p.titel}${p.actieOmschrijving ? `\t[${p.actieOmschrijving}]` : ""}`;
}

program
  .command("plus-zoek <term...>")
  .description(`Zoek PLUS-producten (${PLUS_WINKEL.naam}) met prijs per eenheid en actie op de boodschappenzondag`)
  .option("-p, --paginas <n>", "aantal pagina's van 12 resultaten", "1")
  .option(...leverOptie)
  .action(async (term: string[], o) => {
    const { dag, periode } = plusMomentVan(week(o));
    const resultaten = await zoekPlus(term.join(" "), periode, dag, Number(o.paginas));
    schrijfCache("plus-laatst-gezocht.json", resultaten);
    for (const p of resultaten) console.log(plusRegel(p));
  });

program
  .command("plus-product <skus...>")
  .description("Leg PLUS-producten vast in plus-producten.json (uit de laatste plus-zoek of prijzen); --inhoud zet de inhoud handmatig")
  .option("--inhoud <hoeveelheid>", 'bijv. "1 l", "500 g", "4 stuks"')
  .option(...leverOptie)
  .action((skus: string[], o) => {
    const bekend = bekendePlusPrijzen(week(o));
    const gevonden = skus.map((s) => bekend.get(Number(s))).filter((p): p is PlusProductPrijs => !!p);
    const producten = registreerPlusProducten(gevonden);
    for (const sku of skus) {
      const p = producten[sku];
      if (!p) {
        console.log(`${sku}: onbekend. Zoek het eerst met: npm run ah -- plus-zoek <term>`);
        continue;
      }
      if (o.inhoud) {
        const h = parseHoeveelheid(o.inhoud);
        if (!h) throw new Error(`Kan inhoud "${o.inhoud}" niet lezen`);
        p.inhoud = h;
        p.inhoudHandmatig = true;
      }
      console.log(`${sku}\t${p.titel}\t${p.verpakking}\t${p.inhoud ? formatHoeveelheid(p.inhoud.waarde, p.inhoud.eenheid) : "inhoud onbekend: gebruik --inhoud"}`);
    }
    bewaarPlusProducten(producten);
  });

program
  .command("plus-kandidaten")
  .description("PLUS-producten per artikel die nog niet beoordeeld zijn (standaard alleen als ze per eenheid goedkoper zijn dan AH)")
  .option("--alle", "ook producten die niet goedkoper zijn")
  .option(...leverOptie)
  .action(async (o) => {
    const w = week(o);
    for (const { artikel, ahEenheidsprijs, producten } of plusKandidaten(w, await periodeVan(w), { alle: o.alle })) {
      const ah = ahEenheidsprijs !== null ? formatEenheidsprijs(ahEenheidsprijs, artikel.eenheid) : "?";
      console.log(`\n${artikel.id} (${artikel.naam}), AH normaal ${ah}:`);
      for (const k of producten) console.log(`  ${plusRegel(k.product, artikel.eenheid)}`);
    }
  });

program
  .command("plus-lijst")
  .description("Afvinklijst voor de PLUS-boodschappen van deze week (markdown, per afdeling)")
  .option(...leverOptie)
  .action((o) => {
    const regels = renderPlusLijst(week(o).bestelling, laadPlusProducten(), PLUS_WINKEL.naam);
    console.log(regels.length ? regels.join("\n") : "Deze week niets bij PLUS.");
  });

const voorraad = program.command("voorraad").description("Voorraad bekijken en tellen");
voorraad
  .command("verwacht")
  .description("Verwachte voorraad per artikel (laatste telling + levering − verbruik)")
  .option(...leverOptie)
  .action((o) => {
    for (const r of verwachteVoorraad(week(o))) {
      const e = r.artikel.eenheid;
      const f = (x: number) => formatHoeveelheid(Math.round(x), e);
      console.log(`${r.artikel.id}\t${f(r.verwacht)}\t(geteld ${f(r.geteld)} + geleverd ${f(r.ontvangen)} − recepten ${f(r.recepten)} − standaard ${f(r.standaard)})`);
    }
  });
voorraad
  .command("telling [paren...]")
  .description('Leg de telling vast: artikel=hoeveelheid ("melk=2000" of "melk=2 l"); niet genoemd = verwachte waarde')
  .option(...leverOptie)
  .action((p: string[] = [], o) => {
    const artikelen = new Map(laadArtikelen().map((a) => [a.id, a]));
    const { verbruik, nietGemeten } = verwerkTelling(week(o), paren(p, artikelen));
    console.log("Telling opgeslagen.");
    if (nietGemeten) console.log(`Verbruik niet gemeten: ${nietGemeten}.`);
    for (const v of verbruik) {
      const e = artikelen.get(v.artikel)!.eenheid;
      console.log(`${v.artikel}: deze week ${formatHoeveelheid(Math.round(v.gemeten), e)}, gemiddeld ${formatHoeveelheid(Math.round(v.gemiddelde), e)}/week`);
    }
  });
voorraad
  .command("zet <paren...>")
  .description("Pas de voorraad tussendoor aan zonder verbruik te meten (bijv. kattengrit=0)")
  .action((p: string[]) => {
    const artikelen = new Map(laadArtikelen().map((a) => [a.id, a]));
    const v = laadVoorraad();
    Object.assign(v.artikelen, paren(p, artikelen));
    bewaarVoorraad(v);
    console.log("Voorraad bijgewerkt.");
  });

program
  .command("menu")
  .description("Stel 6 diners voor (maandag t/m zaterdag)")
  .option(...leverOptie)
  .action(async (o) => {
    const w = week(o);
    const v = menuVoorstel(w, await periodeVan(w));
    console.log(v.rouleren ? "Rouleren actief (≥ 18 recepten)." : "Minder dan 18 recepten: herhalen toegestaan.");
    for (const m of v.menu) console.log(`${m.dag}\t${m.recept.id}\t${m.recept.naam}\t${m.score?.redenen.join("; ") ?? ""}`);
    console.log("\nAlle scores:");
    for (const s of v.scores.slice(0, 12)) console.log(`  ${s.score.toFixed(1)}\t${s.receptId}\t${s.redenen.join("; ")}`);
  });

program
  .command("menu-zet <dagen...>")
  .description('Leg het menu vast: "maandag=recept-id" ...; --dubbel en --vooruit met recept-ids')
  .option("--dubbel <ids...>", "recepten die dubbel gekookt worden")
  .option("--vooruit <ids...>", "recepten voor volgende week waarvan bonusingrediënten nu al gekocht worden")
  .option(...leverOptie)
  .action((dagen: string[], o) => {
    const w = week(o);
    const recepten = new Set(laadRecepten().map((r) => r.id));
    const vast = new Set(w.menu.filter((m) => m.vastgezet).map((m) => m.recept));
    const menu: Week["menu"] = dagen.map((d) => {
      const [dag, recept] = d.split("=");
      if (!recept || !recepten.has(recept)) throw new Error(`Onbekend recept in "${d}"`);
      return { dag: dag as Week["menu"][number]["dag"], recept, dubbel: (o.dubbel ?? []).includes(recept), vastgezet: vast.has(recept) };
    });
    for (const id of o.vooruit ?? []) if (!recepten.has(id)) throw new Error(`Onbekend recept "${id}"`);
    bewaarWeek({ ...w, menu, vooruitRecepten: o.vooruit ?? [] });
    console.log(`Menu voor ${w.week} opgeslagen (${menu.length} dagen).`);
  });

program
  .command("persoonlijke-bonus <productId> <omschrijving>")
  .description('Leg een geactiveerde persoonlijke bonus vast, bijv. 450534 "1+1 gratis" [--nu 0.59]')
  .option("--nu <prijs>", "actieprijs per stuk als die bekend is")
  .option(...leverOptie)
  .action((id: string, omschrijving: string, o) => {
    const w = week(o);
    const pb = w.persoonlijkeBonus.filter((p) => p.productId !== Number(id));
    pb.push({ productId: Number(id), omschrijving, ...(o.nu ? { nu: Number(o.nu) } : {}) });
    bewaarWeek({ ...w, persoonlijkeBonus: pb });
    console.log("Persoonlijke bonus opgeslagen. Draai `prijzen` opnieuw als het product nieuw is.");
  });

program
  .command("advies")
  .description("Bereken de bestelling voor het vastgelegde menu en sla die op in de week")
  .option("--extra <paren...>", "extra producten productId=aantal (bijv. aanvulling tot het minimum)")
  .option(...leverOptie)
  .action(async (o) => {
    const w = week(o);
    if (!w.menu.length) console.log("Let op: nog geen menu vastgelegd; alleen standaardproducten.");
    const extra = (o.extra ?? []).map((p: string) => {
      const [id, n] = p.split("=");
      return { productId: Number(id), aantal: Number(n ?? 1) };
    });
    const a = maakAdvies(w, await periodeVan(w), extra);
    bewaarWeek({ ...w, bestelling: a.regels, totaal: a.totaal, besparing: a.besparing, totaalPlus: a.totaalPlus, plusVoordeel: a.plus?.naarPlus ? a.plus.voordeel : 0 });
    for (const r of a.regels) console.log(`${r.winkel.toUpperCase()}\t${r.reden}\t${r.aantal}×\t${formatEuro(r.kosten)}\t${r.titel}\t${r.toelichting ?? ""}`);
    if (a.plus) console.log(`\n${a.plus.reden}`);
    const splitsing = a.totaalPlus > 0 ? ` (AH ${formatEuro(a.totaalAh)}, PLUS ${formatEuro(a.totaalPlus)})` : "";
    console.log(`\nTotaal ${formatEuro(a.totaal)}${splitsing}, bespaard met bonus ${formatEuro(a.besparing)}.`);
    if (a.onderMinimum > 0) {
      console.log(`\nAH-bestelling onder minimum (${formatEuro(a.onderMinimum)} tekort). Aanvulsuggesties (bonus eerst):`);
      for (const s of a.aanvulSuggesties.slice(0, 10)) console.log(`  ${s.productId}\t${s.bonus ? "BONUS\t" : "\t"}${s.titel} (${s.artikel.id})`);
    }
    if (a.meldingen.length) console.log(`\nMeldingen:\n- ${a.meldingen.join("\n- ")}`);
  });

program
  .command("ontvangen <paren...>")
  .description("Leg vast wat er vorige week werkelijk geleverd is: productId=aantal ...")
  .option("--week <week>", "week (standaard de vorige bestelde week)")
  .option(...leverOptie)
  .action((p: string[], o) => {
    const w = o.week ? alleWeken().find((x) => x.week === o.week) : vorigeWeek(week(o).week);
    if (!w) throw new Error("Geen vorige week gevonden.");
    const ontvangen = p.map((x) => {
      const [id, n] = x.split("=");
      return { productId: Number(id), aantal: Number(n) };
    });
    bewaarWeek({ ...w, ontvangen });
    console.log(`Ontvangen voor ${w.week} opgeslagen (${ontvangen.length} producten).`);
  });

program
  .command("gekookt <ids...>")
  .description("Markeer recepten van vorige week als NIET gekookt (--niet) of gekookt")
  .option("--niet", "deze recepten zijn niet gekookt")
  .option(...leverOptie)
  .action((ids: string[], o) => {
    const w = vorigeWeek(week(o).week);
    if (!w) throw new Error("Geen vorige week gevonden.");
    const menu = w.menu.map((m) => ({ ...m, gekookt: ids.includes(m.recept) ? !o.niet : (m.gekookt ?? true) }));
    bewaarWeek({ ...w, menu });
    console.log(`Vorige week (${w.week}) bijgewerkt.`);
  });

program
  .command("afronden")
  .description("Markeer de week als besteld, leg vooruit-aankopen vast en schrijf de weeksamenvatting")
  .option(...leverOptie)
  .action((o) => {
    const w = rondWeekAf(week(o));
    const md = renderWeekMd(w, laadRecepten(), [], { producten: laadPlusProducten(), winkel: PLUS_WINKEL.naam });
    const pad = join(WEKEN, `${w.week}.md`);
    writeFileSync(pad, md, "utf8");
    console.log(`Week ${w.week} afgerond. Samenvatting: ${pad}`);
  });

program
  .command("samenvatting")
  .description("Toon de weeksamenvatting (markdown)")
  .option(...leverOptie)
  .action((o) => console.log(renderWeekMd(week(o), laadRecepten(), [], { producten: laadPlusProducten(), winkel: PLUS_WINKEL.naam })));

program
  .command("recepten-md")
  .description("Maak recepten.md opnieuw uit data/recepten.json")
  .action(() => {
    const md = renderReceptenMd(laadRecepten(), new Map(laadArtikelen().map((a) => [a.id, a])), laadProducten(), alleWeken());
    writeFileSync(join(ROOT, "recepten.md"), md, "utf8");
    console.log("recepten.md bijgewerkt.");
  });

program
  .command("standaardlijst <json>")
  .description("Vergelijk het AH-standaardlijstje (output van `web standaardlijst`) met de standaardartikelen")
  .action((tekst: string) => {
    const lijst = JSON.parse(tekst) as { items: { productId: number }[] };
    const artikelen = laadArtikelen();
    const producten = laadProducten();
    const v = vergelijkStandaardlijst(
      lijst.items.map((i) => i.productId),
      artikelen,
    );
    const naam = (id: number) => producten[String(id)]?.titel ?? `product ${id} (draai: product ${id})`;
    if (!v.nieuw.length && !v.wordtStandaard.length && !v.verdwenen.length) return console.log("Standaardlijst ongewijzigd.");
    for (const id of v.nieuw) console.log(`NIEUW\t${id}\t${naam(id)}`);
    for (const x of v.wordtStandaard) console.log(`WORDT STANDAARD\t${x.productId}\t${naam(x.productId)}\t(artikel ${x.artikel})`);
    for (const id of v.verdwenen) console.log(`VERDWENEN\t${id}\t${artikelen.find((a) => a.id === id)?.naam}`);
  });

program
  .command("controle")
  .description("Controleer of alle data klopt (verwijzingen, inhoud van producten)")
  .action(() => {
    const artikelen = laadArtikelen();
    const ids = new Set(artikelen.map((a) => a.id));
    const producten = laadProducten();
    const plusProducten = laadPlusProducten();
    const fouten: string[] = [];
    for (const a of artikelen) {
      for (const p of a.plus) {
        const prod = plusProducten[String(p)];
        if (!prod) fouten.push(`${a.id}: PLUS-product ${p} staat niet in plus-producten.json (draai: plus-product ${p})`);
        else if (!prod.inhoud || prod.inhoud.eenheid !== a.eenheid) fouten.push(`${a.id}: inhoud van PLUS ${p} "${prod.titel}" onbekend in ${a.eenheid} (draai: plus-product ${p} --inhoud ...)`);
      }
      for (const p of a.producten) {
        const prod = producten[String(p)];
        if (!prod) fouten.push(`${a.id}: product ${p} staat niet in producten.json (draai: product ${p})`);
        else if (!prod.inhoud || prod.inhoud.eenheid !== a.eenheid) fouten.push(`${a.id}: inhoud van ${p} "${prod.titel}" onbekend in ${a.eenheid}`);
      }
      if (a.standaard && a.verbruikPerWeek === undefined) fouten.push(`${a.id}: standaardartikel zonder verbruikPerWeek`);
      if ((a.standaard || a.voorraadkast) && !a.houdbaarheidDagen) fouten.push(`${a.id}: houdbaarheid onbekend (nodig om in te slaan)`);
    }
    for (const r of laadRecepten()) for (const i of r.ingredienten) if (!ids.has(i.artikel)) fouten.push(`recept ${r.id}: onbekend artikel ${i.artikel}`);
    console.log(fouten.length ? `${fouten.length} problemen:\n- ${fouten.join("\n- ")}` : "Alles klopt.");
  });

const web = program.command("web").description("JavaScript voor Claude in Chrome (uitvoeren op een ah.nl-tabblad, ingelogd)");
web.command("mand").description("Lees de winkelmand").action(() => console.log(scriptLeesMand()));
web
  .command("vul-mand")
  .description("Voeg de bestelling van de week toe aan de winkelmand")
  .option(...leverOptie)
  .action((o) => console.log(scriptVulMand(week(o).bestelling.filter((r) => r.winkel === "ah").map((r) => ({ productId: r.productId, aantal: r.aantal })))));
web
  .command("standaardlijst")
  .description("Lees het AH-standaardlijstje")
  .action(() => console.log(scriptLeesLijst(STANDAARD_LIJST)));
web.command("lijst <id>").description("Lees een favorietenlijstje").action((id: string) => console.log(scriptLeesLijst(id)));
web.command("lijsten").description("Alle favorietenlijstjes met URL (uitvoeren op ah.nl, ingelogd)").action(() => console.log(scriptAlleLijsten()));
web
  .command("maak-lijst <recept-id>")
  .description("Maak het AH-lijstje voor een recept (producten = standaardproduct per ingrediënt, inclusief voorraadkast)")
  .action((id: string) => {
    const r = laadRecepten().find((x) => x.id === id);
    if (!r) throw new Error(`Onbekend recept ${id}`);
    const artikelen = new Map(laadArtikelen().map((a) => [a.id, a]));
    const producten = laadProducten();
    const regels = r.ingredienten.map((i) => {
      const a = artikelen.get(i.artikel);
      if (!a) throw new Error(`Onbekend artikel ${i.artikel}`);
      const p = producten[String(a.producten[0])];
      const aantal = p?.inhoud && p.inhoud.eenheid === a.eenheid ? Math.max(1, Math.ceil(i.hoeveelheid / p.inhoud.waarde)) : 1;
      return { productId: a.producten[0]!, aantal };
    });
    console.log(scriptMaakLijst(r.naam, regels));
  });

program.parseAsync().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
