import { describe, expect, it } from "vitest";
import { parseActie } from "../domain/actie.js";
import { inhoudVanProduct } from "../domain/eenheden.js";
import { leesApiVersie, ZOEK_ACTIE } from "./client.js";
import { naarPlusPrijs, plusBoodschappenDag, plusPeriode, type Plp } from "./producten.js";

// Velden zoals plus.nl ze op 13 december 2026 teruggaf (zoekresultaten, PLUS Beetsterzwaag).
const plp = (deel: Partial<Plp>): Plp => ({
  SKU: "114068",
  Brand: "PLUS",
  Name: "PLUS Courgette groen",
  Product_Subtitle: "Per 1 st",
  Slug: "plus-courgette-groen-stuk-114068",
  OriginalPrice: "0.85",
  NewPrice: "0.0",
  Packging: "Stuk",
  Categories: { List: [{ Name: "Aardappelen, groente, fruit" }, { Name: "Groente" }] },
  IsAvailable: true,
  PromotionLabel: "",
  PromotionStartDate: "1900-01-01",
  PromotionEndDate: "1900-01-01",
  ...deel,
});
const periode = { start: "2026-12-09", eind: "2026-12-15" };
const zondag = "2026-12-13";
const actie = { PromotionStartDate: "2026-12-09", PromotionEndDate: "2026-12-15" };

describe("naarPlusPrijs", () => {
  it("normale prijs zonder actie", () => {
    const p = naarPlusPrijs(plp({}), periode, zondag)!;
    expect(p).toMatchObject({ productId: 114068, prijs: 0.85, nu: null, actieOmschrijving: null, verpakking: "1 st", categorie: "Aardappelen, groente, fruit › Groente" });
    expect(inhoudVanProduct(p.verpakking, null)).toEqual({ waarde: 1, eenheid: "stuk" });
  });

  it("prijsverlaging zonder actietekst → actieprijs per stuk", () => {
    const p = naarPlusPrijs(plp({ NewPrice: "0.69", ...actie }), periode, zondag)!;
    expect(p).toMatchObject({ prijs: 0.85, nu: 0.69, actieCode: "BONUS", actieOmschrijving: "nu 0.69 i.p.v. 0.85" });
    expect(parseActie(p.actieOmschrijving, p.actieCode)).toEqual({ soort: "stukprijs" });
  });

  it('"60 % KORTING" met NewPrice → actieprijs per stuk', () => {
    const p = naarPlusPrijs(plp({ Name: "Knorr Cup-a-Soup Tomaat", Product_Subtitle: "Per 54 g", OriginalPrice: "2.25", NewPrice: "0.900", PromotionLabel: "60 % KORTING", ...actie }), periode, zondag)!;
    expect(p).toMatchObject({ prijs: 2.25, nu: 0.9, actieOmschrijving: "60 % korting", verpakking: "54 g" });
  });

  it('"1+1 GRATIS" → groepsactie, geen actieprijs', () => {
    const p = naarPlusPrijs(plp({ Name: "Koopmans Boerencake bakmix", Product_Subtitle: "Per 400 g", OriginalPrice: "1.55", PromotionLabel: "1+1 GRATIS", ...actie }), periode, zondag)!;
    expect(p).toMatchObject({ prijs: 1.55, nu: null, actieCode: null, actieOmschrijving: "1+1 gratis" });
    expect(parseActie(p.actieOmschrijving, p.actieCode)).toEqual({ soort: "groep", aantal: 2, betaalStuks: 1 });
  });

  it('"3 VOOR 2.50" → groepsactie met vast bedrag', () => {
    const p = naarPlusPrijs(plp({ OriginalPrice: "0.99", PromotionLabel: "3 VOOR 2.50", PromotionStartDate: "2026-11-25", PromotionEndDate: "2027-01-05" }), periode, zondag)!;
    expect(parseActie(p.actieOmschrijving, p.actieCode)).toEqual({ soort: "groep", aantal: 3, bedrag: 2.5 });
  });

  it("actie die op zondag (nog) niet geldt telt niet", () => {
    const p = naarPlusPrijs(plp({ NewPrice: "0.69", PromotionLabel: "", PromotionStartDate: "2026-12-16", PromotionEndDate: "2026-12-22" }), periode, zondag)!;
    expect(p).toMatchObject({ nu: null, actieOmschrijving: null });
  });

  it('alleen een label zonder voordeel ("OP=OP") wordt genegeerd', () => {
    const p = naarPlusPrijs(plp({ PromotionLabel: "OP=OP", ...actie }), periode, zondag)!;
    expect(p).toMatchObject({ nu: null, actieOmschrijving: null });
  });

  it("geen prijs of vreemd artikelnummer → overslaan", () => {
    expect(naarPlusPrijs(plp({ OriginalPrice: "0" }), periode, zondag)).toBeNull();
    expect(naarPlusPrijs(plp({ SKU: "abc" }), periode, zondag)).toBeNull();
  });

  it('"Per kilo" blijft leesbaar als 1 kg', () => {
    const p = naarPlusPrijs(plp({ Product_Subtitle: "Per kilo" }), periode, zondag)!;
    expect(inhoudVanProduct(p.verpakking, null)).toEqual({ waarde: 1000, eenheid: "g" });
  });
});

describe("PLUS-week", () => {
  it("zondag 13 december valt in de actieweek woensdag 9 t/m dinsdag 15 december", () => {
    expect(plusPeriode("2026-12-13")).toEqual({ start: "2026-12-09", eind: "2026-12-15" });
    expect(plusPeriode("2026-12-09")).toEqual({ start: "2026-12-09", eind: "2026-12-15" });
    expect(plusPeriode("2026-12-15")).toEqual({ start: "2026-12-09", eind: "2026-12-15" });
    expect(plusPeriode("2026-12-16")).toEqual({ start: "2026-12-16", eind: "2026-12-22" });
  });

  it("boodschappendag is de zondag vóór de AH-bezorging", () => {
    expect(plusBoodschappenDag("2026-12-14")).toBe("2026-12-13");
  });
});

describe("leesApiVersie", () => {
  it("vindt de API-versie van de zoekactie in het OutSystems-script", () => {
    const script = `return controller.callDataAction("DataActionGetProductListAndCategoryInfo", "${ZOEK_ACTIE}", "cafT+CKg7ockKx+9Kx_BsQ", function (b) {`;
    expect(leesApiVersie(script, ZOEK_ACTIE)).toBe("cafT+CKg7ockKx+9Kx_BsQ");
    expect(leesApiVersie("niets", ZOEK_ACTIE)).toBeNull();
  });
});
