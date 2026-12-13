// Lage-niveau client voor de zoekfunctie van plus.nl (OutSystems "screenservices"), zonder login.
// De website stuurt bij elk verzoek versiecodes mee die veranderen als PLUS de site bijwerkt;
// die halen we dan opnieuw op (moduleversioninfo en het script van de zoekpagina).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const BASIS = "https://www.plus.nl";
const VERSIE_BESTAND = join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".cache", "plus-versie.json");
const MAX_POGINGEN = 3;

/** Zoekactie van de productlijstpagina. */
export const ZOEK_ACTIE = "screenservices/ECP_Composition_CW/ProductLists/PLP_Content_Accessibility/DataActionGetProductListAndCategoryInfo";
const ZOEK_SCRIPT = "/scripts/ECP_Composition_CW.ProductLists.PLP_Content_Accessibility.mvc.js";

/** Standaard CSRF-token van OutSystems voor anonieme bezoekers (hetzelfde voor iedereen). */
const ANONIEM_CSRF = "T6C+9iB49TLra4jEsMeSckDMNhQ=";

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  Accept: "application/json",
  "Content-Type": "application/json; charset=UTF-8",
  "X-CSRFToken": ANONIEM_CSRF,
  "OutSystems-locale": "nl-NL",
};

export class PlusFout extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly endpoint: string,
  ) {
    super(message);
    this.name = "PlusFout";
  }
}

export interface Versie {
  moduleVersion: string;
  apiVersion: string;
}

/** Laatst bekende waarden (13 december 2026); worden automatisch ververst als PLUS de site bijwerkt. */
const STANDAARD_VERSIE: Versie = { moduleVersion: "ZYWot9NuZHJ1s7fYw2vRMQ", apiVersion: "cafT+CKg7ockKx+9Kx_BsQ" };

const VersieSchema = z.object({ moduleVersion: z.string(), apiVersion: z.string() });
let versieInGeheugen: Versie | null = null;

async function leesVersie(): Promise<Versie> {
  if (versieInGeheugen) return versieInGeheugen;
  try {
    versieInGeheugen = VersieSchema.parse(JSON.parse(await readFile(VERSIE_BESTAND, "utf8")));
  } catch {
    versieInGeheugen = STANDAARD_VERSIE;
  }
  return versieInGeheugen;
}

/** Haalt de actuele versiecodes op bij plus.nl en bewaart ze. */
export async function verversVersie(): Promise<Versie> {
  const info = await metRetry("/moduleservices/moduleversioninfo", () =>
    fetch(`${BASIS}/moduleservices/moduleversioninfo?${Date.now()}`, { headers: HEADERS }),
  );
  const { versionToken } = parse(z.object({ versionToken: z.string() }), await info.json().catch(() => null), "moduleversioninfo");
  const script = await metRetry(ZOEK_SCRIPT, () => fetch(`${BASIS}${ZOEK_SCRIPT}?${Date.now()}`, { headers: HEADERS }));
  const apiVersion = leesApiVersie(await script.text(), ZOEK_ACTIE);
  if (!apiVersion) throw new PlusFout(`Kon de API-versie van de PLUS-zoekfunctie niet vinden in ${ZOEK_SCRIPT}`, null, ZOEK_SCRIPT);
  versieInGeheugen = { moduleVersion: versionToken, apiVersion };
  await mkdir(dirname(VERSIE_BESTAND), { recursive: true });
  await writeFile(VERSIE_BESTAND, JSON.stringify(versieInGeheugen), "utf8");
  return versieInGeheugen;
}

/** Zoekt in een OutSystems-script de API-versie van een data-actie: callDataAction("Naam", "pad", "<versie>"). */
export function leesApiVersie(script: string, actiePad: string): string | null {
  const pad = actiePad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`callDataAction\\("[^"]+", "${pad}", "([^"]+)"`).exec(script)?.[1] ?? null;
}

const wacht = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isTijdelijk = (status: number) => status === 429 || status >= 500;

async function metRetry(endpoint: string, doe: () => Promise<Response>): Promise<Response> {
  for (let poging = 1; ; poging++) {
    let res: Response;
    try {
      res = await doe();
    } catch (e) {
      if (poging >= MAX_POGINGEN) throw new PlusFout(`plus.nl onbereikbaar (${endpoint}): ${(e as Error).message}`, null, endpoint);
      await wacht(500 * 2 ** (poging - 1));
      continue;
    }
    if (res.ok) return res;
    if (!isTijdelijk(res.status) || poging >= MAX_POGINGEN) {
      const tekst = (await res.text().catch(() => "")).slice(0, 200);
      throw new PlusFout(`plus.nl gaf HTTP ${res.status} voor ${endpoint}${tekst ? `: ${tekst}` : ""}`, res.status, endpoint);
    }
    await wacht(500 * 2 ** (poging - 1));
  }
}

const AntwoordSchema = z.object({
  versionInfo: z.object({ hasModuleVersionChanged: z.boolean(), hasApiVersionChanged: z.boolean() }).nullish(),
  data: z.unknown().optional(),
  exception: z.object({ name: z.string().nullish(), message: z.string().nullish() }).nullish(),
});

/**
 * Roept een data-actie aan met de gegeven schermvariabelen.
 * Zijn de versiecodes verouderd, dan worden ze één keer ververst en wordt het verzoek herhaald.
 */
export async function plusActie(actie: string, viewName: string, variabelen: Record<string, unknown>): Promise<unknown> {
  for (let ververst = false; ; ververst = true) {
    const versionInfo = ververst ? await verversVersie() : await leesVersie();
    const body = JSON.stringify({ versionInfo, viewName, screenData: { variables: variabelen } });
    const res = await metRetry(actie, () => fetch(`${BASIS}/${actie}`, { method: "POST", headers: HEADERS, body }));
    const ruw = parse(AntwoordSchema, await res.json().catch(() => null), actie);
    const verouderd = ruw.versionInfo?.hasApiVersionChanged || ruw.versionInfo?.hasModuleVersionChanged || !!ruw.exception;
    if (verouderd && !ververst) continue;
    if (ruw.exception) throw new PlusFout(`plus.nl gaf een fout voor ${actie}: ${ruw.exception.message ?? ruw.exception.name ?? "onbekend"}`, null, actie);
    return ruw.data;
  }
}

export function parse<T>(schema: z.ZodType<T>, waarde: unknown, endpoint: string): T {
  const r = schema.safeParse(waarde);
  if (!r.success) throw new PlusFout(`Onverwacht antwoord van plus.nl (${endpoint}): ${z.prettifyError(r.error)}`, null, endpoint);
  return r.data;
}
