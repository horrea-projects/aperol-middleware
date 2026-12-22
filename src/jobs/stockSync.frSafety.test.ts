import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { selectByrdStockForWarehouse } from "../utils/warehouseStock";
import {
  groupShopifyLevelsByNormalizedSku,
  mergeQuantitiesBySku,
} from "../utils/skuNormalize";
import type { InventoryAdjustInput } from "../services/shopifyService";

const FR_WH = "mvg-fr-warehouse";
const RAL_WH = "ral-de-warehouse";
const SHARED_LOCATION = "104720695673";

/**
 * Reproduit la logique de planification d’ajustements de `runStockSyncForRegion`
 * sans appels réseau — pour prouver que FR ne touche jamais les SKU RAL.
 */
function planAdjustments(options: {
  wmsItems: { sku: string; quantity: number }[];
  shopifyLevels: {
    sku: string;
    quantity: number;
    inventoryItemId: string;
  }[];
}): InventoryAdjustInput[] {
  const wmsMerged = mergeQuantitiesBySku(options.wmsItems);
  const { inventoryItemsBySku } = groupShopifyLevelsByNormalizedSku(
    options.shopifyLevels,
  );
  const toApply: InventoryAdjustInput[] = [];
  for (const [sku, wmsQty] of wmsMerged) {
    const shopItems = inventoryItemsBySku.get(sku) ?? [];
    for (const item of shopItems) {
      const delta = wmsQty - item.quantity;
      if (delta === 0) continue;
      toApply.push({
        sku,
        quantity: delta,
        inventoryItemId: item.inventoryItemId,
        changeFromQuantity: item.quantity,
      });
    }
  }
  return toApply;
}

describe("FR (MVG) sync safety on shared Shopify location", () => {
  const byrdProducts = [
    {
      sku: "RAL-MERCH-1",
      stocksByWarehouse: { [RAL_WH]: { available: 200 } },
    },
    {
      sku: "RAL-MERCH-2",
      stocksByWarehouse: { [RAL_WH]: { available: 50 } },
    },
    {
      sku: "717001",
      stocksByWarehouse: { [FR_WH]: { available: 124 } },
    },
    {
      sku: "717002",
      stocksByWarehouse: { [FR_WH]: { available: 0 } },
    },
  ];

  /** Location partagée : RAL + MVG présents côté Shopify. */
  const sharedShopifyLevels = [
    { sku: "RAL-MERCH-1", quantity: 200, inventoryItemId: "gid://ii/ral1" },
    { sku: "RAL-MERCH-2", quantity: 50, inventoryItemId: "gid://ii/ral2" },
    { sku: "717001", quantity: 100, inventoryItemId: "gid://ii/717001" },
    { sku: "717002", quantity: 10, inventoryItemId: "gid://ii/717002" },
  ];

  it("ne planifie aucun ajustement sur les SKU RAL (même qty Byrd absente / 0)", () => {
    const frWms = selectByrdStockForWarehouse(byrdProducts, FR_WH, {
      mode: "warehouse_managed_only",
    });
    const toApply = planAdjustments({
      wmsItems: frWms,
      shopifyLevels: sharedShopifyLevels,
    });

    const touched = new Set(toApply.map((a) => a.sku));
    assert.ok(!touched.has("RAL-MERCH-1"), "ne doit pas toucher RAL-MERCH-1");
    assert.ok(!touched.has("RAL-MERCH-2"), "ne doit pas toucher RAL-MERCH-2");
    assert.ok(touched.has("717001"));
    assert.ok(touched.has("717002")); // 0 Byrd vs 10 Shopify → delta négatif OK (SKU MVG)
  });

  it("n’inclut aucun SKU RAL dans la liste WMS FR même si Shopify les a à qty > 0", () => {
    const frWms = selectByrdStockForWarehouse(byrdProducts, FR_WH, {
      mode: "warehouse_managed_only",
    });
    assert.deepEqual(
      frWms.map((i) => i.sku).sort(),
      ["717001", "717002"],
    );
  });

  it("avec allowlist stricte : ignore un SKU MVG hors liste et tout RAL", () => {
    const frWms = selectByrdStockForWarehouse(byrdProducts, FR_WH, {
      mode: "warehouse_managed_only",
      allowlist: new Set(["717001"]),
    });
    const toApply = planAdjustments({
      wmsItems: frWms,
      shopifyLevels: sharedShopifyLevels,
    });
    assert.equal(toApply.length, 1);
    assert.equal(toApply[0].sku, "717001");
    assert.equal(toApply[0].quantity, 24); // 124 - 100
  });

  it("documente la location partagée cible (prod FR)", () => {
    assert.equal(SHARED_LOCATION, "104720695673");
  });
});
