// Beslist of we naar PLUS gaan: alleen als het genoeg oplevert, of als iets nodig is dat alleen PLUS heeft.
import type { Aankoop } from "./bestellen.js";
import { centen } from "./prijs.js";

/** Minimale besparing (€) waarvoor we op zondag naar PLUS gaan. */
export const PLUS_MIN_VOORDEEL = 5;

export interface ArtikelKeuze {
  artikelId: string;
  /** Beste aankoop over AH en PLUS samen. */
  mix: Aankoop | null;
  /** Beste aankoop als alles bij AH moet. */
  alleenAh: Aankoop | null;
  /** Optionele aankoop (bijv. vooruit kopen bij bonus): is nooit zelf een reden om naar PLUS te gaan. */
  optioneel?: boolean;
}

export interface PlusBesluit {
  naarPlus: boolean;
  /** Totale besparing van de PLUS-aankopen ten opzichte van AH. */
  voordeel: number;
  /** Per artikel het voordeel van de PLUS-aankoop. */
  voordeelPerArtikel: Map<string, number>;
  /** Artikelen die nodig zijn en alleen bij PLUS te koop zijn (dan gaan we sowieso). */
  alleenBijPlus: string[];
  reden: string;
}

/** Hoeveel een PLUS-aankoop scheelt ten opzichte van het AH-alternatief, per eenheid over de gekochte hoeveelheid. */
export function plusVoordeel(mix: Aankoop, alleenAh: Aankoop | null): number {
  if (mix.winkel !== "plus" || !alleenAh) return 0;
  return Math.max(0, centen((alleenAh.eenheidsprijs - mix.eenheidsprijs) * mix.hoeveelheid));
}

export function besluitPlus(keuzes: ArtikelKeuze[], drempel = PLUS_MIN_VOORDEEL): PlusBesluit {
  const voordeelPerArtikel = new Map<string, number>();
  const alleenBijPlus: string[] = [];
  let voordeel = 0;
  for (const k of keuzes) {
    if (k.mix?.winkel !== "plus") continue;
    if (!k.alleenAh) {
      if (k.mix.nodigDeel > 0 && !k.optioneel) alleenBijPlus.push(k.artikelId);
      continue;
    }
    const v = plusVoordeel(k.mix, k.alleenAh);
    voordeelPerArtikel.set(k.artikelId, (voordeelPerArtikel.get(k.artikelId) ?? 0) + v);
    voordeel += v;
  }
  voordeel = centen(voordeel);
  const naarPlus = alleenBijPlus.length > 0 || (voordeel > 0 && voordeel >= drempel - 0.005);
  const euro = (n: number) => `€${n.toFixed(2).replace(".", ",")}`;
  const reden = alleenBijPlus.length
    ? `Naar PLUS: ${alleenBijPlus.join(", ")} is alleen daar te koop; PLUS bespaart daarnaast ${euro(voordeel)}.`
    : naarPlus
      ? `Naar PLUS: bespaart ${euro(voordeel)} (drempel ${euro(drempel)}).`
      : voordeel > 0
        ? `Niet naar PLUS: bespaart maar ${euro(voordeel)}, onder de drempel van ${euro(drempel)}. Alles bij AH.`
        : "Niet naar PLUS: niets is daar goedkoper. Alles bij AH.";
  return { naarPlus, voordeel, voordeelPerArtikel, alleenBijPlus, reden };
}
