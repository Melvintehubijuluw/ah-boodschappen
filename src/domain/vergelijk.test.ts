import { describe, expect, it } from "vitest";
import type { Kandidaat } from "./bestellen.js";
import { maakPrijs } from "./testdata.js";
import { parseHandmatig, verschilMetStandaard, vergelijk } from "./vergelijk.js";

const kandidaat = (deel: Pick<Kandidaat, "productId" | "inhoud" | "winkel"> & { prijs: number; nu?: number | null; actie?: string | null; code?: string | null }): Kandidaat => ({
  productId: deel.productId,
  titel: `Product ${deel.productId}`,
  inhoud: deel.inhoud,
  prijs: maakPrijs({
    productId: deel.productId,
    prijs: deel.prijs,
    nu: deel.nu ?? null,
    actieOmschrijving: deel.actie ?? null,
    actieCode: deel.actie ? (deel.code ?? "PERCENTAGE") : null,
  }),
  ...(deel.winkel ? { winkel: deel.winkel } : {}),
});

describe("vergelijk", () => {
  // Echte week 51: Olav's 200 g €5,95 tegen AH Excellent 300 g €11,99 met 50% korting.
  const olav = kandidaat({ productId: 47285, inhoud: 200, prijs: 5.95 });
  const excellent = kandidaat({ productId: 628376, inhoud: 300, prijs: 11.99, nu: 5.99, actie: "50% korting" });

  it("rekent de actieprijs per eenheid en zet de goedkoopste bovenaan", () => {
    const r = vergelijk([olav, excellent], 47285);
    expect(r.map((x) => x.productId)).toEqual([628376, 47285]);
    expect(r[0]!.nuPerEenheid).toBeCloseTo(5.99 / 300);
    expect(r[0]!.normaalPerEenheid).toBeCloseTo(11.99 / 300);
    expect(r[0]!.echteBonus).toBe(true);
    expect(r[1]!.standaard).toBe(true);
    expect(verschilMetStandaard(r[0]!, r)).toBe(33);
    expect(verschilMetStandaard(r[1]!, r)).toBe(0);
  });

  it("zonder actie is de vervanger duurder en zakt hij naar onderen", () => {
    const zonder = kandidaat({ productId: 628376, inhoud: 300, prijs: 11.99 });
    const r = vergelijk([zonder, olav], 47285);
    expect(r.map((x) => x.productId)).toEqual([47285, 628376]);
    expect(verschilMetStandaard(r[1]!, r)).toBe(-34);
  });

  it("2e gratis telt mee bij volle groep", () => {
    const k = kandidaat({ productId: 1, inhoud: 200, prijs: 2.89, nu: 2.89, actie: "2e gratis", code: "X_PLUS_Y_FREE" });
    const r = vergelijk([k], 1);
    expect(r[0]!.nuPerEenheid).toBeCloseTo(2.89 / 400);
  });

  it("permanent volumevoordeel is geen weekbonus", () => {
    const k = kandidaat({ productId: 2, inhoud: 4, prijs: 18.36, nu: 16.52, actie: "10% volume voordeel", code: "BUNDLE_BULK" });
    const r = vergelijk([k], 2);
    expect(r[0]!.echteBonus).toBe(false);
    expect(r[0]!.normaal).toBe(16.52);
    expect(r[0]!.nuPerEenheid).toBeCloseTo(16.52 / 4);
  });

  it("bij gelijke prijs wint AH van PLUS", () => {
    const ah = kandidaat({ productId: 10, inhoud: 1000, prijs: 1 });
    const plus = kandidaat({ productId: 20, inhoud: 1000, prijs: 1, winkel: "plus" });
    expect(vergelijk([plus, ah], 10).map((x) => x.winkel)).toEqual(["ah", "plus"]);
  });

  it("neemt handmatige producten mee", () => {
    const r = vergelijk([olav, excellent], 47285, [parseHandmatig("Olav's groot=5,95/500 g", "g")]);
    expect(r[0]!.winkel).toBe("handmatig");
    expect(r[0]!.nuPerEenheid).toBeCloseTo(5.95 / 500);
  });
});

describe("parseHandmatig", () => {
  it("leest naam, prijs en inhoud", () => {
    expect(parseHandmatig("Olav's=€5,95/200 g", "g")).toEqual({ titel: "Olav's", prijs: 5.95, inhoud: 200 });
    expect(parseHandmatig("Melk=0.79/1 l", "ml")).toEqual({ titel: "Melk", prijs: 0.79, inhoud: 1000 });
  });

  it("weigert een verkeerde eenheid of onleesbare tekst", () => {
    expect(() => parseHandmatig("Melk=0.79/1 l", "g")).toThrow(/ml/);
    expect(() => parseHandmatig("Melk 0.79", "ml")).toThrow(/niet begrepen/);
  });
});
