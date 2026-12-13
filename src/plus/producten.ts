// PLUS-producten zoeken en omzetten naar dezelfde ProductPrijs als bij AH.
import { z } from "zod";
import { parseActie } from "../domain/actie.js";
import { plusDagen } from "../data/store.js";
import type { Periode, ProductPrijs } from "../types.js";
import { parse, plusActie, ZOEK_ACTIE } from "./client.js";

/** Onze PLUS: PLUS Berkenbosch, Molenlaan 8, Beetsterzwaag. */
export const PLUS_WINKEL = {
  naam: "PLUS Berkenbosch, Beetsterzwaag",
  storeId: "907",
  storeNumber: 905,
  channelId: "56078cd5-2251-47f4-b1f9-71a410304304",
} as const;

/** PLUS: maximaal 5 dezelfde aanbiedingen per klant; bij 6 of meer vervalt de korting. */
export const PLUS_MAX_ACTIE = 5;

/** Een PLUS-product met prijs, zoals de zoekfunctie het geeft. `productId` is het PLUS-artikelnummer (SKU). */
export interface PlusProductPrijs extends ProductPrijs {
  /** Categoriepad, bijv. "Zuivel, eieren, boter › Melk › Halfvolle melk". */
  categorie: string | null;
  slug: string;
}

/** PLUS-actieweek: woensdag t/m dinsdag, de week waarin `datum` valt. */
export function plusPeriode(datum: string): Periode {
  const dag = new Date(`${datum}T00:00:00Z`).getUTCDay(); // 0 = zondag, 3 = woensdag
  const start = plusDagen(datum, -((dag - 3 + 7) % 7));
  return { start, eind: plusDagen(start, 6) };
}

/** We halen de PLUS-boodschappen op zondag, de dag vóór de AH-bezorging (maandag). */
export function plusBoodschappenDag(leverdatum: string): string {
  return plusDagen(leverdatum, -1);
}

const getal = (s: string | null | undefined): number => {
  const n = Number((s ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};

export const PlpSchema = z.object({
  SKU: z.string(),
  Brand: z.string().nullish(),
  Name: z.string(),
  Product_Subtitle: z.string().nullish(),
  Slug: z.string().nullish(),
  OriginalPrice: z.string().nullish(),
  NewPrice: z.string().nullish(),
  Packging: z.string().nullish(),
  Categories: z.object({ List: z.array(z.object({ Name: z.string() })) }).nullish(),
  IsAvailable: z.boolean().nullish(),
  PromotionLabel: z.string().nullish(),
  PromotionStartDate: z.string().nullish(),
  PromotionEndDate: z.string().nullish(),
});
export type Plp = z.infer<typeof PlpSchema>;

/**
 * Zet een PLUS-zoekresultaat om. Groepsacties ("1+1 GRATIS", "3 VOOR 2.50") rekenen we zelf uit;
 * bij een actieprijs ("60 % KORTING" of een prijsverlaging zonder tekst) zet PLUS die in NewPrice.
 * Een actie telt alleen als `dag` (de boodschappendag) binnen de actieperiode valt.
 */
export function naarPlusPrijs(p: Plp, periode: Periode, dag: string): PlusProductPrijs | null {
  if (!/^\d+$/.test(p.SKU)) return null;
  const prijs = getal(p.OriginalPrice);
  if (!(prijs > 0)) return null;
  const nieuw = getal(p.NewPrice);
  const label = (p.PromotionLabel ?? "").trim();
  const start = p.PromotionStartDate ?? "1900-01-01";
  const eind = p.PromotionEndDate ?? "1900-01-01";
  const actief = start <= dag && dag <= eind;

  let nu: number | null = null;
  let actieCode: string | null = null;
  let actieOmschrijving: string | null = null;
  if (actief && (label || (nieuw > 0 && nieuw < prijs))) {
    const actie = parseActie(label || null, null);
    if (actie.soort === "groep") {
      actieOmschrijving = label.toLowerCase();
    } else if (nieuw > 0 && nieuw < prijs) {
      nu = nieuw;
      actieCode = "BONUS";
      actieOmschrijving = label ? label.toLowerCase() : `nu ${nieuw.toFixed(2)} i.p.v. ${prijs.toFixed(2)}`;
    }
    // Alleen een label zonder prijsvoordeel (bijv. "OP=OP") negeren we.
  }

  const categorieen = p.Categories?.List.map((c) => c.Name) ?? [];
  return {
    productId: Number(p.SKU),
    titel: p.Name,
    merk: p.Brand || null,
    // "Per 1000 ml" → "1000 ml", "Per 4 st" → "4 st"; "Per kilo" blijft staan (parseHoeveelheid kent "per kilo").
    verpakking: (p.Product_Subtitle ?? "").replace(/^per\s+(?=\d)/i, ""),
    netContents: null,
    prijs,
    nu,
    actieCode,
    actieOmschrijving,
    bestelbaar: p.IsAvailable ?? true,
    periode,
    categorie: categorieen.length ? categorieen.join(" › ") : null,
    slug: p.Slug ?? "",
  };
}

const ZoekAntwoordSchema = z.object({
  TotalPages: z.number().nullish(),
  TotalNumberItems: z.number().nullish(),
  ProductList: z.object({ List: z.array(z.object({ PLP_Str: PlpSchema })) }).nullish(),
});

/** Schermvariabelen van de zoekpagina, zoals de website ze stuurt (met onze winkel ingesteld). */
export function zoekVariabelen(term: string, periode: Periode, pagina = 1): Record<string, unknown> {
  return {
    AppliedFiltersList: { List: [], EmptyListItem: { Name: "", Quantity: "0", IsSelected: false, URL: "" } },
    LocalCategoryID: 0,
    LocalCategoryName: "",
    LocalCategoryParentId: 0,
    LocalCategoryTitle: "",
    IsLoadingMore: pagina > 1,
    IsFirstDataFetched: true,
    ShowFilters: false,
    IsShowData: false,
    StoreNumber: PLUS_WINKEL.storeNumber,
    StoreChannel: PLUS_WINKEL.channelId,
    CheckoutId: "",
    IsOrderEditMode: false,
    PageNumber: pagina,
    OrderEditId: "",
    IsListRendered: false,
    IsAlreadyFetch: true,
    IsPromotionBannersFetched: false,
    Period: { FromDate: periode.start, ToDate: periode.eind },
    UserStoreId: PLUS_WINKEL.storeId,
    HideDummy: false,
    IsPromotionBannersRendered: false,
    ApplyOnClose: false,
    OneWelcomeUserId: "",
    _oneWelcomeUserIdInDataFetchStatus: 1,
    CategorySlug: "",
    _categorySlugInDataFetchStatus: 1,
    SearchKeyword: term,
    _searchKeywordInDataFetchStatus: 1,
    IsDesktop: true,
    _isDesktopInDataFetchStatus: 1,
    IsSearch: true,
    _isSearchInDataFetchStatus: 1,
    URLPageNumber: pagina,
    _uRLPageNumberInDataFetchStatus: 1,
    FilterQueryURL: "",
    _filterQueryURLInDataFetchStatus: 1,
    IsMobile: false,
    _isMobileInDataFetchStatus: 1,
    IsTablet: false,
    _isTabletInDataFetchStatus: 1,
    Monitoring_FlowTypeId: 2,
    _monitoring_FlowTypeIdInDataFetchStatus: 1,
    IsCustomerUnderAge: false,
    _isCustomerUnderAgeInDataFetchStatus: 1,
  };
}

/** Zoekt PLUS-producten (12 per pagina) met prijzen en acties voor de periode en boodschappendag. */
export async function zoekPlus(term: string, periode: Periode, dag: string, paginas = 1): Promise<PlusProductPrijs[]> {
  const uit: PlusProductPrijs[] = [];
  for (let pagina = 1; pagina <= paginas; pagina++) {
    const data = parse(ZoekAntwoordSchema, await plusActie(ZOEK_ACTIE, "MainFlow.SearchPage", zoekVariabelen(term, periode, pagina)), "PLUS zoeken");
    for (const { PLP_Str } of data.ProductList?.List ?? []) {
      const p = naarPlusPrijs(PLP_Str, periode, dag);
      if (p) uit.push(p);
    }
    if (pagina >= (data.TotalPages ?? 1)) break;
  }
  return uit;
}
