// Producten van één artikel naast elkaar: normale prijs en actieprijs per eenheid, goedkoopste eerst.
import type { Kandidaat } from "./bestellen.js";
import { parseActie } from "./actie.js";
import { besteEenheidsprijs, isEchteBonus, regulierePrijs } from "./prijs.js";
import type { Eenheid } from "../types.js";
import { parseHoeveelheid } from "./eenheden.js";

export interface VergelijkRegel {
  winkel: "ah" | "plus" | "handmatig";
  productId: number | null;
  titel: string;
  /** Inhoud per verpakking in de eenheid van het artikel. */
  inhoud: number;
  /** Prijs per verpakking zonder weekactie. */
  normaal: number;
  normaalPerEenheid: number;
  /** Laagste prijs per eenheid deze week (bij volle actiegroepen). */
  nuPerEenheid: number;
  actie: string | null;
  echteBonus: boolean;
  /** Het standaardproduct van het artikel (producten[0]). */
  standaard: boolean;
}

export interface HandmatigProduct {
  titel: string;
  prijs: number;
  inhoud: number;
}

/**
 * Leest een handmatig product: "naam=prijs/inhoud", bijv. "Olav's 500 g=5,95/500 g".
 * De inhoud moet in de eenheid van het artikel zijn (g, ml of stuks).
 */
export function parseHandmatig(tekst: string, eenheid: Eenheid): HandmatigProduct {
  const m = /^(.*)=\s*€?\s*(\d+(?:[.,]\d+)?)\s*\/\s*(.+)$/.exec(tekst.trim());
  if (!m) throw new Error(`Handmatig product "${tekst}" niet begrepen. Gebruik: "naam=prijs/inhoud", bijv. "Olav's=5,95/200 g"`);
  const inhoud = parseHoeveelheid(m[3]!);
  if (!inhoud) throw new Error(`Inhoud "${m[3]}" niet begrepen (bijv. 200 g, 1 l, 4 stuks).`);
  if (inhoud.eenheid !== eenheid) throw new Error(`Inhoud "${m[3]}" is in ${inhoud.eenheid}, het artikel rekent in ${eenheid}.`);
  return { titel: m[1]!.trim() || "Handmatig", prijs: Number(m[2]!.replace(",", ".")), inhoud: inhoud.waarde };
}

export function vergelijk(kandidaten: Kandidaat[], standaardId: number | null, handmatig: HandmatigProduct[] = []): VergelijkRegel[] {
  const regels: VergelijkRegel[] = kandidaten.map((k) => {
    const actie = parseActie(k.prijs.actieOmschrijving, k.prijs.actieCode);
    const normaal = regulierePrijs(k.prijs);
    const bonus = isEchteBonus(k.prijs, actie);
    return {
      winkel: k.winkel ?? "ah",
      productId: k.productId,
      titel: k.titel,
      inhoud: k.inhoud,
      normaal,
      normaalPerEenheid: normaal / k.inhoud,
      // Zonder echte weekbonus telt de normale prijs (permanent volumevoordeel zit al in `normaal`).
      nuPerEenheid: bonus ? Math.min(normaal / k.inhoud, besteEenheidsprijs(k.prijs, actie, k.inhoud)) : normaal / k.inhoud,
      actie: k.prijs.actieOmschrijving,
      echteBonus: bonus,
      standaard: (k.winkel ?? "ah") === "ah" && k.productId === standaardId,
    };
  });
  for (const h of handmatig) {
    regels.push({
      winkel: "handmatig",
      productId: null,
      titel: h.titel,
      inhoud: h.inhoud,
      normaal: h.prijs,
      normaalPerEenheid: h.prijs / h.inhoud,
      nuPerEenheid: h.prijs / h.inhoud,
      actie: null,
      echteBonus: false,
      standaard: false,
    });
  }
  // Goedkoopste eerst; bij gelijke prijs wint AH, daarna het standaardproduct.
  const winkelVolgorde = { ah: 0, plus: 1, handmatig: 2 } as const;
  return regels.sort(
    (a, b) =>
      a.nuPerEenheid - b.nuPerEenheid ||
      winkelVolgorde[a.winkel] - winkelVolgorde[b.winkel] ||
      Number(b.standaard) - Number(a.standaard),
  );
}

/** Hoeveel % de regel per eenheid goedkoper (negatief: duurder) is dan de normale prijs van het standaardproduct. */
export function verschilMetStandaard(regel: VergelijkRegel, regels: VergelijkRegel[]): number | null {
  const std = regels.find((r) => r.standaard);
  if (!std || std.normaalPerEenheid <= 0) return null;
  return Math.round((1 - regel.nuPerEenheid / std.normaalPerEenheid) * 100);
}
