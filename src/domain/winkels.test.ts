import { describe, expect, it } from "vitest";
import { bepaalAankoop, type Aankoop, type Kandidaat } from "./bestellen.js";
import { maakPrijs } from "./testdata.js";
import { besluitPlus, plusVoordeel } from "./winkels.js";

// Melk in ml; AH €0,79/L, PLUS-huismerk €0,85/L normaal.
const kandidaat = (productId: number, winkel: "ah" | "plus", prijs: number, extra: Partial<Kandidaat> & { nu?: number; actie?: string } = {}): Kandidaat => ({
  productId,
  titel: `${winkel} ${productId}`,
  inhoud: 1000,
  winkel,
  prijs: maakPrijs({ productId, prijs, nu: extra.nu ?? null, actieOmschrijving: extra.actie ?? null, actieCode: extra.nu ? "BONUS" : null }),
  ...(extra.maxAantal ? { maxAantal: extra.maxAantal } : {}),
});
const behoefte = (nodig: number, ruimte = 0) => ({ artikelId: "melk", nodig, voorraad: 0, ruimte, eenheid: "ml" as const });

const aankoop = (deel: Partial<Aankoop>): Aankoop => ({
  productId: 1,
  winkel: "ah",
  titel: "x",
  aantal: 1,
  kosten: 1,
  hoeveelheid: 1000,
  nodigDeel: 1000,
  inslaanDeel: 0,
  eenheidsprijs: 0.001,
  referentieEenheidsprijs: 0.001,
  besparing: 0,
  reden: "nodig",
  toelichting: "",
  ...deel,
});

describe("bepaalAankoop over twee winkels", () => {
  it("bij gelijke prijs wint AH (eerst in de lijst)", () => {
    const { aankoop: a } = bepaalAankoop(behoefte(2000), [kandidaat(1, "ah", 0.79), kandidaat(2, "plus", 0.79)]);
    expect(a).toMatchObject({ productId: 1, winkel: "ah" });
  });

  it("PLUS goedkoper → PLUS, met winkel in de aankoop", () => {
    const { aankoop: a } = bepaalAankoop(behoefte(2000), [kandidaat(1, "ah", 0.79), kandidaat(2, "plus", 0.85, { nu: 0.59, actie: "nu 0.59" })]);
    expect(a).toMatchObject({ productId: 2, winkel: "plus", aantal: 2, kosten: 1.18 });
  });

  it("PLUS-actie: inslaan tot maximaal 5 stuks", () => {
    const plus = kandidaat(2, "plus", 0.85, { nu: 0.5, actie: "nu 0.50", maxAantal: 5 });
    const { aankoop: a } = bepaalAankoop(behoefte(1000, 20000), [kandidaat(1, "ah", 0.79), plus]);
    expect(a).toMatchObject({ productId: 2, aantal: 5, reden: "inslaan" });
  });

  it("meer nodig dan het actiemaximum → die actie valt af", () => {
    const plus = kandidaat(2, "plus", 0.85, { nu: 0.5, actie: "nu 0.50", maxAantal: 5 });
    const { aankoop: a } = bepaalAankoop(behoefte(6000), [kandidaat(1, "ah", 0.79), plus]);
    expect(a).toMatchObject({ productId: 1, winkel: "ah", aantal: 6 });
  });
});

describe("besluitPlus", () => {
  const plus = (voordeelPerL: number, liters: number) =>
    aankoop({ winkel: "plus", hoeveelheid: liters * 1000, eenheidsprijs: 0.001 - voordeelPerL / 1000 });

  it("voordeel = verschil per eenheid × gekochte hoeveelheid", () => {
    expect(plusVoordeel(plus(0.2, 10), aankoop({}))).toBe(2);
    expect(plusVoordeel(aankoop({}), aankoop({}))).toBe(0);
  });

  it("onder €5 → niet naar PLUS", () => {
    const b = besluitPlus([{ artikelId: "a", mix: plus(0.499, 10), alleenAh: aankoop({}) }]);
    expect(b).toMatchObject({ naarPlus: false, voordeel: 4.99 });
    expect(b.reden).toContain("onder de drempel van €5,00");
  });

  it("€5 of meer (opgeteld over artikelen) → naar PLUS", () => {
    const b = besluitPlus([
      { artikelId: "a", mix: plus(0.3, 10), alleenAh: aankoop({}) },
      { artikelId: "b", mix: plus(0.2, 10), alleenAh: aankoop({}) },
      { artikelId: "c", mix: aankoop({}), alleenAh: aankoop({}) },
    ]);
    expect(b).toMatchObject({ naarPlus: true, voordeel: 5 });
    expect(b.voordeelPerArtikel.get("a")).toBe(3);
  });

  it("iets nodig dat alleen PLUS heeft → altijd naar PLUS", () => {
    const b = besluitPlus([{ artikelId: "a", mix: plus(0, 1), alleenAh: null }]);
    expect(b).toMatchObject({ naarPlus: true, alleenBijPlus: ["a"] });
  });

  it("optionele aankoop (vooruit) die alleen PLUS heeft → geen reden om te gaan", () => {
    const b = besluitPlus([{ artikelId: "a", mix: plus(0, 1), alleenAh: null, optioneel: true }]);
    expect(b.naarPlus).toBe(false);
  });

  it("niets goedkoper bij PLUS → niet naar PLUS", () => {
    expect(besluitPlus([{ artikelId: "a", mix: aankoop({}), alleenAh: aankoop({}) }]).naarPlus).toBe(false);
  });
});
