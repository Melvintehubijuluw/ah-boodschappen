// Afvinklijst voor de PLUS-boodschappen op zondag, gegroepeerd per afdeling.
import type { BestelRegel, PlusProduct } from "../data/schema.js";
import { formatEuro } from "../domain/eenheden.js";

export function renderPlusLijst(regels: BestelRegel[], producten: Record<string, PlusProduct>, winkel: string): string[] {
  const plus = regels.filter((r) => r.winkel === "plus");
  if (!plus.length) return [];
  const afdeling = (r: BestelRegel) => producten[String(r.productId)]?.categorie?.split(" › ")[0] ?? "Overig";
  const groepen = new Map<string, BestelRegel[]>();
  for (const r of plus) groepen.set(afdeling(r), [...(groepen.get(afdeling(r)) ?? []), r]);

  const totaal = plus.reduce((s, r) => s + r.kosten, 0);
  const voordeel = plus.reduce((s, r) => s + (r.plusVoordeel ?? 0), 0);
  const uit = [`## Bij PLUS halen (zondag, ${winkel})`, "", `**Totaal:** ${formatEuro(totaal)} · **Goedkoper dan AH:** ${formatEuro(voordeel)}`, ""];
  for (const [naam, lijst] of [...groepen].sort(([a], [b]) => a.localeCompare(b))) {
    uit.push(`**${naam}**`, "");
    for (const r of lijst) {
      // Toelichting begint met de actietekst, bijv. "1+1 gratis: €0,75/L ..." of "normale prijs: ...".
      const label = (r.toelichting ?? "").replace(/^voor volgende week: /, "").split(":")[0]?.trim();
      const actie = label && label !== "normale prijs" ? ` (${label})` : "";
      const vooruit = r.reden === "vooruit" ? " · voor volgende week" : r.reden === "inslaan" ? " · inslaan" : "";
      uit.push(`- [ ] ${r.aantal}× ${r.titel} · ${formatEuro(r.kosten)}${actie}${vooruit}`);
    }
    uit.push("");
  }
  uit.push("_PLUS: maximaal 5 dezelfde aanbiedingen per klant; bij 6 of meer vervalt de korting._", "");
  return uit;
}
