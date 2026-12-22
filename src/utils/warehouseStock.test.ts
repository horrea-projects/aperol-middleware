import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseSkuAllowlistCsv,
  selectByrdStockForWarehouse,
  type ByrdProductStockSource,
} from "./warehouseStock";

const UK_WH = "uk-warehouse-id";
const FR_WH = "fr-mvg-warehouse-id";
const RAL_WH = "ral-germany-warehouse-id";

/** Catalogue réaliste : merch RAL + bouteilles MVG (+ un SKU présent sur les deux). */
function sampleCatalog(): ByrdProductStockSource[] {
  return [
    {
      sku: "MERCH-TSHIRT-001",
      name: "T-shirt RAL only",
      stocksByWarehouse: {
        [RAL_WH]: { available: 307 },
      },
    },
    {
      sku: "MERCH-CAP-002",
      name: "Casquette RAL only",
      stocksByWarehouse: {
        [RAL_WH]: { available: 50 },
      },
    },
    {
      sku: "717001",
      name: "Bottle Aperol 1L",
      stocksByWarehouse: {
        [FR_WH]: { available: 124 },
        // Pas de RAL — bouteille FR
      },
    },
    {
      sku: "717002",
      name: "Prosecco Riccadonna 75cL",
      stocksByWarehouse: {
        [FR_WH]: { available: 42 },
      },
    },
    {
      sku: "717005",
      name: "Pack x3 Aperol Spritz",
      stocksByWarehouse: {
        [FR_WH]: { available: 0 }, // stock à zéro mais géré MVG
      },
    },
    {
      sku: "UK-SKU-100",
      name: "UK product",
      stocksByWarehouse: {
        [UK_WH]: { available: 10 },
      },
    },
  ];
}

describe("selectByrdStockForWarehouse — UK all_products", () => {
  it("inclut tous les produits avec qty 0 hors entrepôt UK", () => {
    const items = selectByrdStockForWarehouse(sampleCatalog(), UK_WH, {
      mode: "all_products",
    });
    const bySku = new Map(items.map((i) => [i.sku, i.quantity]));
    assert.equal(bySku.get("UK-SKU-100"), 10);
    assert.equal(bySku.get("717001"), 0);
    assert.equal(bySku.get("MERCH-TSHIRT-001"), 0);
    assert.equal(items.length, 6);
  });
});

describe("selectByrdStockForWarehouse — FR warehouse_managed_only (sécurité RAL)", () => {
  it("n’inclut JAMAIS les SKU RAL-only (pas de clé MVG)", () => {
    const items = selectByrdStockForWarehouse(sampleCatalog(), FR_WH, {
      mode: "warehouse_managed_only",
    });
    const skus = items.map((i) => i.sku).sort();
    assert.deepEqual(skus, ["717001", "717002", "717005"]);
    assert.ok(!skus.includes("MERCH-TSHIRT-001"));
    assert.ok(!skus.includes("MERCH-CAP-002"));
    assert.ok(!skus.includes("UK-SKU-100"));
  });

  it("conserve qty 0 pour un SKU MVG géré (ne pas l’exclure)", () => {
    const items = selectByrdStockForWarehouse(sampleCatalog(), FR_WH, {
      mode: "warehouse_managed_only",
    });
    const pack = items.find((i) => i.sku === "717005");
    assert.ok(pack);
    assert.equal(pack!.quantity, 0);
  });

  it("avec allowlist : uniquement les SKU listés (même absents du catalogue)", () => {
    const items = selectByrdStockForWarehouse(sampleCatalog(), FR_WH, {
      mode: "warehouse_managed_only",
      allowlist: new Set(["717001", "717999-FUTURE"]),
    });
    assert.equal(items.length, 2);
    const bySku = new Map(items.map((i) => [i.sku, i.quantity]));
    assert.equal(bySku.get("717001"), 124);
    assert.equal(bySku.get("717999-FUTURE"), 0);
    // Merch RAL hors allowlist → absent
    assert.equal(bySku.has("MERCH-TSHIRT-001"), false);
  });

  it("ne bascule jamais sur le stock RAL si la clé MVG est absente", () => {
    const items = selectByrdStockForWarehouse(
      [
        {
          sku: "RAL-ONLY",
          stocksByWarehouse: { [RAL_WH]: { available: 999 } },
        },
      ],
      FR_WH,
      { mode: "warehouse_managed_only" },
    );
    assert.equal(items.length, 0);
  });
});

describe("parseSkuAllowlistCsv", () => {
  it("parse CSV et normalise", () => {
    const set = parseSkuAllowlistCsv(" 717001 , 717002,  ");
    assert.equal(set.size, 2);
    assert.ok(set.has("717001"));
    assert.ok(set.has("717002"));
  });

  it("vide si undefined", () => {
    assert.equal(parseSkuAllowlistCsv(undefined).size, 0);
    assert.equal(parseSkuAllowlistCsv("").size, 0);
  });
});
