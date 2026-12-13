// Live tests tegen plus.nl; draaien alleen met PLUS_LIVE=1.
import { describe, expect, it } from "vitest";
import { verversVersie } from "./client.js";
import { plusPeriode, zoekPlus } from "./producten.js";

describe.skipIf(!process.env.PLUS_LIVE)("plus.nl (live)", () => {
  const vandaag = new Date().toISOString().slice(0, 10);

  it("haalt de actuele versiecodes op", async () => {
    const v = await verversVersie();
    expect(v.moduleVersion).toMatch(/^[\w+/=-]{10,}$/);
    expect(v.apiVersion).toMatch(/^[\w+/=-]{10,}$/);
  });

  it("zoekt halfvolle melk bij PLUS Beetsterzwaag", async () => {
    const res = await zoekPlus("halfvolle melk", plusPeriode(vandaag), vandaag);
    expect(res.length).toBeGreaterThan(3);
    const melk = res.find((p) => /halfvolle melk/i.test(p.titel) && p.verpakking === "1000 ml");
    expect(melk?.prijs).toBeGreaterThan(0.5);
    expect(melk?.categorie).toContain("Zuivel");
  });

  it("leest meerdere pagina's", async () => {
    const res = await zoekPlus("kaas", plusPeriode(vandaag), vandaag, 2);
    expect(res.length).toBeGreaterThan(12);
  });
});
