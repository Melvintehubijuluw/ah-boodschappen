// De weekflow: prijzen ophalen, voorraad bijhouden, menu voorstellen en een bestelling adviseren.
// Alle rekenwerk zit in src/domain; dit bestand koppelt data, AH-prijzen en rekenlogica.
import { bonusProducten, periodeVoorDatum, productPrijzen } from "./ah/index.js";
import { GELIJKTIJDIG, parallel } from "./ah/client.js";
import type { Artikel, BestelRegel, PlusProduct, Product, Recept, Week } from "./data/schema.js";
import {
  alleWeken,
  bewaarArtikelen,
  bewaarPlusProducten,
  bewaarProducten,
  bewaarVoorraad,
  bewaarVooruit,
  bewaarWeek,
  dagenTussen,
  isoWeek,
  laadArtikelen,
  laadPlusProducten,
  laadProducten,
  laadRecepten,
  laadVoorraad,
  laadVooruit,
  laadWeek,
  leesCache,
  schrijfCache,
  vandaag,
  volgendeMaandag,
} from "./data/store.js";
import { parseActie } from "./domain/actie.js";
import { bepaalAankoop, maxVoorraad, meetVenster, nietMeetbaar, werkVerbruikBij, type Aankoop, type Behoefte, type Kandidaat } from "./domain/bestellen.js";
import { besluitPlus, plusVoordeel, type ArtikelKeuze, type PlusBesluit } from "./domain/winkels.js";
import { formatEuro, inhoudVanProduct } from "./domain/eenheden.js";
import { dagVolgorde, kiesMenu, type PlanContext, type ReceptScore } from "./domain/planner.js";
import { besteEenheidsprijs, isEchteBonus, regulierePrijs } from "./domain/prijs.js";
import type { BonusProduct, Periode, ProductPrijs } from "./types.js";
import { PLUS_MAX_ACTIE, plusBoodschappenDag, plusPeriode, zoekPlus, type PlusProductPrijs } from "./plus/index.js";

export const MINIMUM_BESTELLING = 50;
export const DAGEN = ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag"] as const;

// ---------- Week en periode ----------

/** Week voor de eerstvolgende bezorging (maandag), of een bestaande open week. */
export function huidigeWeek(leverdatum = volgendeMaandag()): Week {
  const week = isoWeek(leverdatum);
  return laadWeek(week) ?? { week, leverdatum, status: "open", menu: [], vooruitRecepten: [], persoonlijkeBonus: [], bestelling: [] };
}

/** Week die vóór de gegeven week het laatst besteld is. */
export function vorigeWeek(week: string): Week | null {
  const eerder = alleWeken().filter((w) => w.week < week && w.status !== "open");
  return eerder.at(-1) ?? null;
}

export async function periodeVan(w: Week): Promise<Periode> {
  const p = await periodeVoorDatum(w.leverdatum);
  if (!p) throw new Error(`Geen bonusperiode gevonden voor ${w.leverdatum}. De bonus van volgende week verschijnt vrijdag rond 13:00.`);
  return p;
}

// ---------- Producten en prijzen ----------

/** Werkt producten.json bij met titel/verpakking/inhoud uit AH-data (handmatige inhoud blijft staan). */
export function registreerProducten(prijzen: Iterable<ProductPrijs>): Record<string, Product> {
  const producten = laadProducten();
  for (const p of prijzen) {
    const oud = producten[String(p.productId)];
    producten[String(p.productId)] = {
      id: p.productId,
      titel: p.titel,
      merk: p.merk,
      verpakking: p.verpakking,
      inhoud: oud?.inhoudHandmatig ? oud.inhoud : (inhoudVanProduct(p.verpakking, p.netContents) ?? oud?.inhoud ?? null),
      inhoudHandmatig: oud?.inhoudHandmatig ?? false,
      bijgewerkt: vandaag(),
    };
  }
  bewaarProducten(producten);
  return producten;
}

/** Haalt de prijzen van alle bekende producten (en de bonus) op voor de periode en bewaart ze in de cache. */
export async function haalPrijzen(periode: Periode, extraIds: number[] = []): Promise<{ prijzen: number; bonus: number }> {
  const artikelen = laadArtikelen();
  const ids = new Set<number>([...artikelen.flatMap((a) => a.producten), ...extraIds]);
  const prijzen = await productPrijzen([...ids], periode);
  schrijfCache(`prijzen-${periode.start}.json`, [...prijzen.values()]);
  registreerProducten(prijzen.values());
  const bonus = await bonusProducten(periode);
  schrijfCache(`bonus-${periode.start}.json`, bonus);
  return { prijzen: prijzen.size, bonus: bonus.length };
}

export function bonusUitCache(periode: Periode): BonusProduct[] {
  return leesCache<BonusProduct[]>(`bonus-${periode.start}.json`) ?? [];
}

/** Alle bekende prijzen voor de periode: producten uit de cache, aangevuld met bonusproducten en persoonlijke bonus. */
export function prijsKaart(periode: Periode, w?: Week): Map<number, ProductPrijs> {
  const kaart = new Map<number, ProductPrijs>();
  for (const p of bonusUitCache(periode)) kaart.set(p.productId, p);
  const cache = leesCache<ProductPrijs[]>(`prijzen-${periode.start}.json`);
  if (!cache) throw new Error(`Geen prijzen in cache voor ${periode.start}. Draai eerst: npm run ah -- prijzen`);
  for (const p of cache) kaart.set(p.productId, p);
  for (const pb of w?.persoonlijkeBonus ?? []) {
    const p = kaart.get(pb.productId);
    if (p) kaart.set(pb.productId, { ...p, nu: pb.nu ?? p.nu, actieOmschrijving: pb.omschrijving, actieCode: "PERSOONLIJK" });
  }
  return kaart;
}

/** Kandidaten (standaardproduct + goedgekeurde vervangers) voor een artikel, met inhoud in de eenheid van het artikel. */
export function kandidatenVoor(a: Artikel, kaart: Map<number, ProductPrijs>, producten: Record<string, Product>, meldingen: string[]): Kandidaat[] {
  const uit: Kandidaat[] = [];
  for (const id of a.producten) {
    const prijs = kaart.get(id);
    const prod = producten[String(id)];
    if (!prijs) {
      meldingen.push(`${a.naam}: geen prijs voor product ${id} (niet leverbaar of niet opgehaald).`);
      continue;
    }
    if (!prod?.inhoud || prod.inhoud.eenheid !== a.eenheid) {
      meldingen.push(`${a.naam}: inhoud van "${prijs.titel}" (${id}) onbekend in ${a.eenheid}. Zet met: npm run ah -- product ${id} --inhoud "<hoeveelheid>"`);
      continue;
    }
    uit.push({ productId: id, titel: prijs.titel, inhoud: prod.inhoud.waarde, prijs });
  }
  return uit;
}

/** Bonusproducten die mogelijk een vervanger zijn voor een artikel (Claude beoordeelt of het hetzelfde product is). */
export function bonusKandidaten(periode: Periode): { artikel: Artikel; producten: BonusProduct[] }[] {
  const bonus = bonusUitCache(periode);
  const woorden = (t: string) => t.toLowerCase().split(/[^a-z0-9à-ÿ]+/).filter((w) => w.length > 2);
  return laadArtikelen()
    .map((artikel) => {
      const zoek = woorden(artikel.zoekterm ?? artikel.naam);
      const bekend = new Set([...artikel.producten, ...artikel.afgewezen]);
      const producten = bonus.filter((b) => {
        if (bekend.has(b.productId)) return false;
        const titel = b.titel.toLowerCase();
        return zoek.length > 0 && zoek.every((w) => titel.includes(w));
      });
      return { artikel, producten };
    })
    .filter((x) => x.producten.length > 0);
}

// ---------- PLUS ----------

/** PLUS-actieweek en boodschappendag (zondag vóór de AH-bezorging) van een week. */
export function plusMomentVan(w: Week): { dag: string; periode: Periode } {
  const dag = plusBoodschappenDag(w.leverdatum);
  return { dag, periode: plusPeriode(dag) };
}

/** Werkt plus-producten.json bij met titel, verpakking, inhoud en categorie (handmatige inhoud blijft staan). */
export function registreerPlusProducten(prijzen: Iterable<PlusProductPrijs>): Record<string, PlusProduct> {
  const producten = laadPlusProducten();
  for (const p of prijzen) {
    const oud = producten[String(p.productId)];
    producten[String(p.productId)] = {
      id: p.productId,
      titel: p.titel,
      merk: p.merk,
      verpakking: p.verpakking,
      inhoud: oud?.inhoudHandmatig ? oud.inhoud : (inhoudVanProduct(p.verpakking, null) ?? oud?.inhoud ?? null),
      inhoudHandmatig: oud?.inhoudHandmatig ?? false,
      bijgewerkt: vandaag(),
      categorie: p.categorie,
      slug: p.slug,
    };
  }
  bewaarPlusProducten(producten);
  return producten;
}

/**
 * Zoekt bij PLUS op de zoekterm van elk artikel (prijzen van bekende producten én nieuwe kandidaten),
 * en daarna op de titel van bekende PLUS-producten die niet gevonden zijn.
 */
export async function haalPlusPrijzen(w: Week): Promise<{ periode: Periode; prijzen: number; ontbrekend: string[] }> {
  const { dag, periode } = plusMomentVan(w);
  const artikelen = laadArtikelen();
  const bekendeProducten = laadPlusProducten();
  const prijzen = new Map<number, PlusProductPrijs>();
  const perArtikel: Record<string, number[]> = {};

  const resultaten = await parallel(artikelen, GELIJKTIJDIG, (a) => zoekPlus(a.zoekterm ?? a.naam, periode, dag));
  artikelen.forEach((a, i) => {
    const lijst = resultaten[i] ?? [];
    perArtikel[a.id] = lijst.map((p) => p.productId);
    for (const p of lijst) prijzen.set(p.productId, p);
  });

  const bekend = new Set(artikelen.flatMap((a) => a.plus));
  const missend = [...bekend].filter((id) => !prijzen.has(id) && bekendeProducten[String(id)]);
  const tweede = await parallel(missend, GELIJKTIJDIG, (id) => zoekPlus(bekendeProducten[String(id)]!.titel, periode, dag));
  for (const lijst of tweede) for (const p of lijst) if (!prijzen.has(p.productId)) prijzen.set(p.productId, p);

  schrijfCache(`plus-prijzen-${periode.start}.json`, [...prijzen.values()]);
  schrijfCache(`plus-zoek-${periode.start}.json`, perArtikel);
  registreerPlusProducten([...prijzen.values()].filter((p) => bekend.has(p.productId)));
  const ontbrekend = [...bekend].filter((id) => !prijzen.has(id)).map((id) => `${id} ${bekendeProducten[String(id)]?.titel ?? ""}`.trim());
  return { periode, prijzen: prijzen.size, ontbrekend };
}

/** PLUS-prijzen uit de cache voor de week; null als `prijzen` nog niet gedraaid is. */
export function plusKaart(w: Week): Map<number, PlusProductPrijs> | null {
  const { periode } = plusMomentVan(w);
  const cache = leesCache<PlusProductPrijs[]>(`plus-prijzen-${periode.start}.json`);
  return cache ? new Map(cache.map((p) => [p.productId, p])) : null;
}

/** Goedgekeurde PLUS-producten van een artikel als kandidaat (met het actiemaximum van PLUS). */
export function plusKandidatenVoor(a: Artikel, kaart: Map<number, PlusProductPrijs>, producten: Record<string, PlusProduct>, meldingen: string[]): Kandidaat[] {
  const uit: Kandidaat[] = [];
  for (const id of a.plus) {
    const prijs = kaart.get(id);
    const prod = producten[String(id)];
    if (!prijs) {
      meldingen.push(`${a.naam}: geen PLUS-prijs voor ${id} ${prod?.titel ?? ""} (niet gevonden op plus.nl).`);
      continue;
    }
    if (!prijs.bestelbaar) continue;
    if (!prod?.inhoud || prod.inhoud.eenheid !== a.eenheid) {
      meldingen.push(`${a.naam}: inhoud van PLUS "${prijs.titel}" (${id}) onbekend in ${a.eenheid}. Zet met: npm run ah -- plus-product ${id} --inhoud "<hoeveelheid>"`);
      continue;
    }
    const actie = parseActie(prijs.actieOmschrijving, prijs.actieCode);
    uit.push({
      productId: id,
      titel: prijs.titel,
      inhoud: prod.inhoud.waarde,
      prijs,
      winkel: "plus",
      ...(isEchteBonus(prijs, actie) ? { maxAantal: PLUS_MAX_ACTIE } : {}),
    });
  }
  return uit;
}

export interface PlusKandidaat {
  product: PlusProductPrijs;
  inhoud: number | null;
  /** € per basiseenheid bij PLUS, nu (met actie). */
  eenheidsprijs: number | null;
}

/**
 * PLUS-zoekresultaten per artikel die nog niet goedgekeurd of afgewezen zijn.
 * Standaard alleen producten die per eenheid goedkoper zijn dan de normale AH-prijs (die zijn interessant).
 */
export function plusKandidaten(w: Week, periode: Periode, opties: { alle?: boolean } = {}): { artikel: Artikel; ahEenheidsprijs: number | null; producten: PlusKandidaat[] }[] {
  const { periode: pp } = plusMomentVan(w);
  const perArtikel = leesCache<Record<string, number[]>>(`plus-zoek-${pp.start}.json`);
  const kaart = plusKaart(w);
  if (!perArtikel || !kaart) throw new Error("Geen PLUS-zoekresultaten in cache. Draai eerst: npm run ah -- prijzen");
  const ahKaart = prijsKaart(periode, w);
  const producten = laadProducten();
  return laadArtikelen()
    .map((artikel) => {
      const ah = kandidatenVoor(artikel, ahKaart, producten, []);
      const ahEenheidsprijs = ah.length ? Math.min(...ah.map((k) => regulierePrijs(k.prijs) / k.inhoud)) : null;
      const bekend = new Set([...artikel.plus, ...artikel.plusAfgewezen]);
      const lijst: PlusKandidaat[] = [];
      for (const id of perArtikel[artikel.id] ?? []) {
        const product = kaart.get(id);
        if (!product || bekend.has(id)) continue;
        const h = inhoudVanProduct(product.verpakking, null);
        const inhoud = h && h.eenheid === artikel.eenheid ? h.waarde : null;
        const eenheidsprijs = inhoud ? besteEenheidsprijs(product, parseActie(product.actieOmschrijving, product.actieCode), inhoud) : null;
        const goedkoper = ahEenheidsprijs === null || eenheidsprijs === null || eenheidsprijs < ahEenheidsprijs;
        if (opties.alle || goedkoper) lijst.push({ product, inhoud, eenheidsprijs });
      }
      return { artikel, ahEenheidsprijs, producten: lijst };
    })
    .filter((x) => x.producten.length > 0);
}

// ---------- Voorraad ----------

function productNaarArtikel(artikelen: Artikel[]): Map<number, Artikel> {
  const m = new Map<number, Artikel>();
  for (const a of artikelen) for (const id of a.producten) if (!m.has(id)) m.set(id, a);
  return m;
}

/** Hoeveelheid per artikel die een week heeft opgeleverd (werkelijk ontvangen, anders de bestelling). */
function ontvangenPerArtikel(w: Week, artikelen: Artikel[], producten: Record<string, Product>, plusProducten: Record<string, PlusProduct>): Map<string, number> {
  const naarArtikel = productNaarArtikel(artikelen);
  const perId = new Map(artikelen.map((a) => [a.id, a]));
  // AH: wat werkelijk geleverd is (bestelgeschiedenis), anders de bestelling. PLUS: wat we zouden halen.
  const ah = w.ontvangen ?? w.bestelling.filter((r) => r.winkel === "ah").map((r) => ({ productId: r.productId, aantal: r.aantal }));
  const uit = new Map<string, number>();
  const tel = (a: Artikel | undefined, inhoud: { waarde: number; eenheid: string } | null | undefined, aantal: number) => {
    if (!a || !inhoud || inhoud.eenheid !== a.eenheid) return;
    uit.set(a.id, (uit.get(a.id) ?? 0) + aantal * inhoud.waarde);
  };
  for (const r of ah) tel(naarArtikel.get(r.productId), producten[String(r.productId)]?.inhoud, r.aantal);
  for (const r of w.bestelling.filter((r) => r.winkel === "plus")) tel(r.artikel ? perId.get(r.artikel) : undefined, plusProducten[String(r.productId)]?.inhoud, r.aantal);
  return uit;
}

/** Wat de recepten van een week (alleen gekookt, dubbel telt 2×) aan artikelen verbruiken. */
export function receptVerbruik(menu: Week["menu"], recepten: Recept[], alleenGekookt = true): Map<string, number> {
  const perId = new Map(recepten.map((r) => [r.id, r]));
  const uit = new Map<string, number>();
  for (const m of menu) {
    if (alleenGekookt && m.gekookt === false) continue;
    const r = perId.get(m.recept);
    if (!r) continue;
    const factor = m.dubbel ? 2 : 1;
    for (const ing of r.ingredienten) uit.set(ing.artikel, (uit.get(ing.artikel) ?? 0) + ing.hoeveelheid * factor);
  }
  return uit;
}

export interface VerwachtRegel {
  artikel: Artikel;
  geteld: number;
  ontvangen: number;
  recepten: number;
  standaard: number;
  verwacht: number;
}

/** Verwachte voorraad nu: laatste telling + vorige levering − recepten − standaardverbruik. */
export function verwachteVoorraad(w: Week): VerwachtRegel[] {
  const artikelen = laadArtikelen();
  const producten = laadProducten();
  const recepten = laadRecepten();
  const voorraad = laadVoorraad();
  const vorige = vorigeWeek(w.week);
  // Alleen de vorige levering meetellen als die ná de laatste telling kwam.
  const telt = vorige && vorige.leverdatum >= voorraad.geteld;
  const ontvangen = telt ? ontvangenPerArtikel(vorige, artikelen, producten, laadPlusProducten()) : new Map<string, number>();
  const verbruikt = telt ? receptVerbruik(vorige.menu, recepten) : new Map<string, number>();
  const weken = voorraad.geteld === "1970-01-01" ? 0 : Math.max(0, dagenTussen(voorraad.geteld, vandaag())) / 7;

  return artikelen.map((a) => {
    const geteld = voorraad.artikelen[a.id] ?? 0;
    const o = ontvangen.get(a.id) ?? 0;
    const rv = verbruikt.get(a.id) ?? 0;
    const sv = a.standaard ? (a.verbruikPerWeek ?? 0) * weken : 0;
    return { artikel: a, geteld, ontvangen: o, recepten: rv, standaard: sv, verwacht: Math.max(0, geteld + o - rv - sv) };
  });
}

/**
 * Verwerkt de telling: niet genoemde artikelen krijgen de verwachte waarde.
 * Voor standaardartikelen wordt het gemeten weekverbruik bijgewerkt.
 */
export function verwerkTelling(
  w: Week,
  correcties: Record<string, number>,
): { verbruik: { artikel: string; gemeten: number; gemiddelde: number }[]; nietGemeten: string | null } {
  const verwacht = verwachteVoorraad(w);
  const voorraad = laadVoorraad();
  const artikelen = laadArtikelen();
  const perId = new Map(artikelen.map((a) => [a.id, a]));
  for (const id of Object.keys(correcties)) if (!perId.has(id)) throw new Error(`Onbekend artikel "${id}"`);

  const nieuw: Record<string, number> = {};
  for (const r of verwacht) nieuw[r.artikel.id] = correcties[r.artikel.id] ?? Math.round(r.verwacht);

  const verbruik: { artikel: string; gemeten: number; gemiddelde: number }[] = [];
  const eerdereTelling = voorraad.geteld !== "1970-01-01";
  const dagen = eerdereTelling ? dagenTussen(voorraad.geteld, vandaag()) : 0;
  const nietGemeten = eerdereTelling ? nietMeetbaar(dagen) : "er is nog geen eerdere telling";
  if (nietGemeten === null) {
    for (const r of verwacht) {
      const a = r.artikel;
      if (!a.standaard) continue;
      const gemeten = Math.max(0, ((r.geteld + r.ontvangen - r.recepten - (nieuw[a.id] ?? 0)) * 7) / dagen);
      // De eerste schatting van de gebruiker telt mee als eerste meting.
      const basis = a.verbruikHistorie.length === 0 && a.verbruikPerWeek !== undefined ? [a.verbruikPerWeek] : a.verbruikHistorie;
      const { historie, gemiddelde } = werkVerbruikBij(basis, gemeten, meetVenster(a));
      a.verbruikHistorie = historie;
      a.verbruikPerWeek = gemiddelde;
      verbruik.push({ artikel: a.id, gemeten, gemiddelde });
    }
    bewaarArtikelen(artikelen);
  }
  bewaarVoorraad({ geteld: vandaag(), artikelen: nieuw });
  bewaarWeek({ ...w, telling: nieuw });
  return { verbruik, nietGemeten };
}

// ---------- Menu ----------

function wekenGeleden(week: string): Map<string, number> {
  const uit = new Map<string, number>();
  const [jaar, nr] = week.split("-W").map(Number) as [number, number];
  for (const w of alleWeken()) {
    if (w.week >= week) continue;
    const [j, n] = w.week.split("-W").map(Number) as [number, number];
    const verschil = (jaar - j) * 52 + (nr - n);
    for (const m of w.menu) if (m.gekookt !== false) uit.set(m.recept, Math.min(uit.get(m.recept) ?? Infinity, verschil));
  }
  return uit;
}

/** Kandidaten van een artikel bij AH en (als er PLUS-prijzen zijn) PLUS. */
type KandidatenVan = (a: Artikel) => Kandidaat[];

/** Bonusbesparing (€) per recept als het deze week gekookt wordt (AH- en PLUS-acties). */
export function receptBesparing(recept: Recept, artikelen: Map<string, Artikel>, kandidaten: KandidatenVan): number {
  let totaal = 0;
  for (const ing of recept.ingredienten) {
    const a = artikelen.get(ing.artikel);
    if (!a || a.voorraadkast) continue;
    const k = kandidaten(a);
    if (!k.length) continue;
    const ref = Math.min(...k.map((x) => regulierePrijs(x.prijs) / x.inhoud));
    const bonus = k
      .map((x) => ({ x, actie: parseActie(x.prijs.actieOmschrijving, x.prijs.actieCode) }))
      .filter(({ x, actie }) => isEchteBonus(x.prijs, actie))
      .map(({ x, actie }) => besteEenheidsprijs(x.prijs, actie, x.inhoud));
    if (!bonus.length) continue;
    totaal += Math.max(0, ref - Math.min(...bonus)) * ing.hoeveelheid;
  }
  return Math.round(totaal * 100) / 100;
}

export interface MenuVoorstel {
  menu: { dag: string; recept: Recept; score?: ReceptScore }[];
  scores: ReceptScore[];
  rouleren: boolean;
}

export function menuVoorstel(w: Week, periode: Periode): MenuVoorstel {
  const recepten = laadRecepten().filter((r) => r.maaltijd === "diner");
  const artikelen = new Map(laadArtikelen().map((a) => [a.id, a]));
  const producten = laadProducten();
  const kaart = prijsKaart(periode, w);
  const pKaart = plusKaart(w);
  const plusProducten = laadPlusProducten();
  const kandidaten: KandidatenVan = (a) => [
    ...kandidatenVoor(a, kaart, producten, []),
    ...(pKaart ? plusKandidatenVoor(a, pKaart, plusProducten, []) : []),
  ];
  const voorraad = laadVoorraad();
  const vorige = vorigeWeek(w.week);

  const besparing = new Map<string, number>();
  const restjes = new Map<string, number>();
  for (const r of recepten) {
    besparing.set(r.id, receptBesparing(r, artikelen, kandidaten));
    let waarde = 0;
    for (const ing of r.ingredienten) {
      const a = artikelen.get(ing.artikel);
      const op = voorraad.artikelen[ing.artikel] ?? 0;
      if (!a?.bederfelijk || op <= 0) continue;
      const k = kandidaten(a);
      const ref = k.length ? Math.min(...k.map((x) => regulierePrijs(x.prijs) / x.inhoud)) : 0;
      waarde += Math.min(op, ing.hoeveelheid) * ref;
    }
    restjes.set(r.id, Math.round(waarde * 100) / 100);
  }

  const vastgezet = laadVooruit()
    .filter((v) => v.voorWeek === w.week)
    .map((v) => v.recept);
  const ctx: PlanContext = {
    wekenGeleden: wekenGeleden(w.week),
    nietGekookt: new Set(vorige?.menu.filter((m) => m.gekookt === false).map((m) => m.recept) ?? []),
    besparing,
    restjes,
    vastgezet: [...new Set(vastgezet)],
    rouleren: recepten.length >= 18,
  };
  const { gekozen, scores } = kiesMenu(recepten, ctx, DAGEN.length);
  const volgorde = dagVolgorde(gekozen, recepten, artikelen);
  const perId = new Map(recepten.map((r) => [r.id, r]));
  return {
    menu: volgorde.map((id, i) => ({ dag: DAGEN[i]!, recept: perId.get(id)!, score: scores.find((s) => s.receptId === id) })),
    scores,
    rouleren: ctx.rouleren,
  };
}

// ---------- Bestellen ----------

export interface Advies {
  regels: BestelRegel[];
  totaal: number;
  /** Deel van het totaal dat bezorgd wordt (AH); hierop geldt het minimumbedrag. */
  totaalAh: number;
  totaalPlus: number;
  besparing: number;
  meldingen: string[];
  onderMinimum: number;
  aanvulSuggesties: { artikel: Artikel; productId: number; titel: string; bonus: boolean }[];
  /** null als er geen PLUS-prijzen zijn (dan alles bij AH). */
  plus: PlusBesluit | null;
}

interface Behoeftepost {
  artikel: Artikel;
  behoefte: Behoefte;
  reden: "gewoon" | "vooruit";
  /** Bij vooruit: alleen echte bonus telt. */
  alleenBonus: boolean;
}

const alsRegel = (artikel: string, a: Aankoop, reden: BestelRegel["reden"], plusVoordeelBedrag: number): BestelRegel => ({
  productId: a.productId,
  winkel: a.winkel,
  titel: a.titel,
  artikel,
  aantal: a.aantal,
  kosten: a.kosten,
  reden,
  toelichting:
    (reden === "vooruit" ? `voor volgende week: ${a.toelichting}` : a.toelichting) +
    (a.winkel === "plus" && plusVoordeelBedrag > 0 ? `; ${formatEuro(plusVoordeelBedrag)} goedkoper dan AH` : ""),
  besparing: a.besparing,
  ...(a.winkel === "plus" ? { plusVoordeel: plusVoordeelBedrag } : {}),
});

export function maakAdvies(w: Week, periode: Periode, extra: { productId: number; aantal: number }[] = []): Advies {
  const artikelen = laadArtikelen();
  const perId = new Map(artikelen.map((a) => [a.id, a]));
  const producten = laadProducten();
  const plusProducten = laadPlusProducten();
  const recepten = laadRecepten();
  const kaart = prijsKaart(periode, w);
  const pKaart = plusKaart(w);
  const meldingen: string[] = [];
  const voorraad = w.telling ?? laadVoorraad().artikelen;
  if (!pKaart && artikelen.some((a) => a.plus.length)) meldingen.push("Geen PLUS-prijzen voor deze week: alles bij AH. Draai `prijzen` om PLUS mee te nemen.");

  // Gereserveerd voor latere weken (vooruit gekocht) telt niet mee als beschikbaar.
  const gereserveerd = new Map<string, number>();
  for (const v of laadVooruit()) if (v.voorWeek > w.week) gereserveerd.set(v.artikel, (gereserveerd.get(v.artikel) ?? 0) + v.hoeveelheid);

  const receptNodig = receptVerbruik(w.menu, recepten, false);
  const vooruitNodig = receptVerbruik(
    w.vooruitRecepten.map((r) => ({ dag: "maandag" as const, recept: r, dubbel: false, vastgezet: true })),
    recepten,
    false,
  );

  // 1. Wat is er nodig?
  const posten: Behoeftepost[] = [];
  for (const a of artikelen) {
    const beschikbaar = Math.max(0, (voorraad[a.id] ?? 0) - (gereserveerd.get(a.id) ?? 0));
    const recept = receptNodig.get(a.id) ?? 0;
    let nodig = recept + (a.standaard ? (a.verbruikPerWeek ?? 0) : 0);
    if (a.voorraadkast) {
      const ondergrens = Math.max(recept, a.minVoorraad ?? 0);
      if (beschikbaar >= ondergrens && beschikbaar > 0) nodig = 0;
      else nodig = Math.max(ondergrens, recept, 1e-6);
    }
    const max = maxVoorraad(a);
    const ruimte = max === null ? 0 : Math.max(0, max - Math.max(nodig, beschikbaar));
    if (nodig <= beschikbaar && ruimte <= 0) continue;
    posten.push({ artikel: a, behoefte: { artikelId: a.id, nodig, voorraad: beschikbaar, ruimte, eenheid: a.eenheid }, reden: "gewoon", alleenBonus: false });
  }
  // Vooruit: alleen ingrediënten die nu in de bonus zijn worden al gekocht.
  for (const [artikelId, hoeveelheid] of vooruitNodig) {
    const a = perId.get(artikelId);
    if (!a) continue;
    posten.push({ artikel: a, behoefte: { artikelId, nodig: hoeveelheid, voorraad: 0, ruimte: 0, eenheid: a.eenheid }, reden: "vooruit", alleenBonus: true });
  }

  // 2. Per post de beste aankoop over AH + PLUS, en de beste bij alleen AH.
  const echteBonus = (k: Kandidaat) => isEchteBonus(k.prijs, parseActie(k.prijs.actieOmschrijving, k.prijs.actieCode));
  const keuzes: (ArtikelKeuze & { post: Behoeftepost; mixMeldingen: string[]; ahMeldingen: string[] })[] = [];
  for (const post of posten) {
    const { artikel: a, behoefte } = post;
    const kandidaatMeldingen: string[] = [];
    let ah = kandidatenVoor(a, kaart, producten, kandidaatMeldingen);
    let plus = pKaart ? plusKandidatenVoor(a, pKaart, plusProducten, kandidaatMeldingen) : [];
    if (post.alleenBonus) {
      ah = ah.filter(echteBonus);
      plus = plus.filter(echteBonus);
      if (!ah.length && !plus.length) continue;
    } else {
      meldingen.push(...kandidaatMeldingen);
      if (!ah.length && !plus.length) {
        if (behoefte.nodig > behoefte.voorraad) meldingen.push(`${a.naam}: nodig maar geen bruikbaar product. Controleer het artikel.`);
        continue;
      }
    }
    // AH-kandidaten eerst: bij gelijke prijs wint AH (geen extra rit).
    const mix = bepaalAankoop(behoefte, [...ah, ...plus]);
    const alleenAh = plus.length ? bepaalAankoop(behoefte, ah) : mix;
    keuzes.push({
      artikelId: a.id,
      optioneel: post.alleenBonus,
      mix: mix.aankoop,
      alleenAh: ah.length ? alleenAh.aankoop : null,
      post,
      mixMeldingen: mix.meldingen,
      ahMeldingen: alleenAh.meldingen,
    });
  }

  // 3. Gaan we naar PLUS?
  const besluit = pKaart ? besluitPlus(keuzes) : null;
  const naarPlus = besluit?.naarPlus ?? false;
  if (besluit && (besluit.voordeel > 0 || besluit.alleenBijPlus.length)) meldingen.push(besluit.reden);

  const regels: BestelRegel[] = [];
  for (const k of keuzes) {
    const a = k.post.artikel;
    const aankoop = naarPlus ? k.mix : k.alleenAh;
    meldingen.push(...(naarPlus ? k.mixMeldingen : k.ahMeldingen).map((x) => `${a.naam}: ${x}`));
    if (!aankoop) {
      if (!naarPlus && k.mix?.winkel === "plus" && k.mix.nodigDeel > 0) meldingen.push(`${a.naam}: alleen bij PLUS te koop, maar we gaan niet naar PLUS.`);
      continue;
    }
    const reden: BestelRegel["reden"] = k.post.reden === "vooruit" ? "vooruit" : aankoop.reden;
    if (reden === "vooruit" && (!a.houdbaarheidDagen || a.houdbaarheidDagen < 10)) {
      meldingen.push(`Vooruit ${a.naam}: houdbaarheid ${a.houdbaarheidDagen ?? "onbekend"} dagen; controleer of het tot volgende week goed blijft.`);
    }
    regels.push(alsRegel(a.id, aankoop, reden, aankoop.winkel === "plus" && k.mix ? plusVoordeel(k.mix, k.alleenAh) : 0));
  }

  for (const e of extra) {
    const p = kaart.get(e.productId);
    if (!p) {
      meldingen.push(`Extra product ${e.productId}: geen prijs bekend.`);
      continue;
    }
    const actie = parseActie(p.actieOmschrijving, p.actieCode);
    const stuk = p.nu !== null && p.nu < p.prijs ? p.nu : p.prijs;
    regels.push({
      productId: e.productId,
      winkel: "ah",
      titel: p.titel,
      artikel: productNaarArtikel(artikelen).get(e.productId)?.id ?? null,
      aantal: e.aantal,
      kosten: Math.round(stuk * e.aantal * 100) / 100,
      reden: "aanvulling",
      toelichting: actie.soort === "geen" ? "aanvulling tot minimumbedrag" : `aanvulling, actie: ${p.actieOmschrijving}`,
      besparing: 0,
    });
  }

  const som = (rs: BestelRegel[]) => Math.round(rs.reduce((s, r) => s + r.kosten, 0) * 100) / 100;
  const totaal = som(regels);
  const totaalAh = som(regels.filter((r) => r.winkel === "ah"));
  const totaalPlus = som(regels.filter((r) => r.winkel === "plus"));
  const besparing = Math.round(regels.reduce((s, r) => s + r.besparing, 0) * 100) / 100;
  const onderMinimum = Math.max(0, Math.round((MINIMUM_BESTELLING - totaalAh) * 100) / 100);

  const aanvulSuggesties: Advies["aanvulSuggesties"] = [];
  if (onderMinimum > 0) {
    for (const a of artikelen) {
      if (!a.houdbaarheidDagen || a.houdbaarheidDagen < 28 || !(a.standaard || a.voorraadkast)) continue;
      for (const k of kandidatenVoor(a, kaart, producten, [])) {
        const bonus = isEchteBonus(k.prijs, parseActie(k.prijs.actieOmschrijving, k.prijs.actieCode));
        aanvulSuggesties.push({ artikel: a, productId: k.productId, titel: k.titel, bonus });
      }
    }
    aanvulSuggesties.sort((x, y) => Number(y.bonus) - Number(x.bonus));
    meldingen.push(`AH-bestelling is ${totaalAh.toFixed(2)} euro: ${onderMinimum.toFixed(2)} euro onder het minimum van ${MINIMUM_BESTELLING} euro.`);
  }

  return { regels, totaal, totaalAh, totaalPlus, besparing, meldingen, onderMinimum, aanvulSuggesties, plus: besluit };
}

/** Markeert de week als besteld en legt vooruit gekochte producten vast. */
export function rondWeekAf(w: Week): Week {
  const volgende = isoWeek(new Date(Date.parse(`${w.leverdatum}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10));
  const vooruit = laadVooruit().filter((v) => v.besteldInWeek !== w.week);
  const producten = laadProducten();
  const plusProducten = laadPlusProducten();
  for (const r of w.bestelling.filter((r) => r.reden === "vooruit")) {
    const inhoud = (r.winkel === "plus" ? plusProducten : producten)[String(r.productId)]?.inhoud;
    if (!r.artikel || !inhoud) continue;
    const recept = w.vooruitRecepten.find((id) => laadRecepten().find((x) => x.id === id)?.ingredienten.some((i) => i.artikel === r.artikel));
    vooruit.push({
      artikel: r.artikel,
      productId: r.productId,
      winkel: r.winkel,
      hoeveelheid: r.aantal * inhoud.waarde,
      recept: recept ?? w.vooruitRecepten[0] ?? "onbekend",
      besteldInWeek: w.week,
      voorWeek: volgende,
    });
  }
  // Reserveringen voor weken die voorbij zijn, vervallen.
  bewaarVooruit(vooruit.filter((v) => v.voorWeek >= w.week));
  const klaar: Week = { ...w, status: "besteld" };
  bewaarWeek(klaar);
  return klaar;
}
