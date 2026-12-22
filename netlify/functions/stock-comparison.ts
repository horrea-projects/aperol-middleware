import type { Handler } from "@netlify/functions";
import {
  assertConfig,
  buildConfig,
  byrdWarehouseIdForRegion,
  getConfig,
  isFrWarehouseSyncConfigured,
  looksLikeShopifyUnauthorizedError,
  parseSyncTarget,
  parseWarehouseRegion,
  runWithConfig,
  shopifyAdminAuthEnvHint,
  shopifyAuthConfigured,
  shopifyLocationIdForRegion,
} from "../../src/config";
import { ShopifyService, type StockLevelItem } from "../../src/services/shopifyService";
import { listByrdProducts, isByrdConfigured } from "../../src/services/byrdClient";
import { guardDashboardAuth } from "../../src/utils/dashboardAuth";
import {
  aggregateProductKindForSku,
  groupShopifyLevelsByNormalizedSku,
  mergeQuantitiesBySku,
  normalizeSku,
  shortShopifyInventoryItemGid
} from "../../src/utils/skuNormalize";
import {
  selectByrdStockForWarehouse,
  warehouseRegionLabel,
  type WarehouseRegion,
} from "../../src/utils/warehouseStock";

function countCommonSkus(
  byrdKeys: Iterable<string>,
  shopifyKeys: Iterable<string>
): number {
  const s = new Set(shopifyKeys);
  let n = 0;
  for (const k of byrdKeys) {
    if (s.has(k)) n += 1;
  }
  return n;
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Cookie",
  "Content-Type": "application/json"
};

export const handler: Handler = async (event) => {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: CORS_HEADERS, body: "" };
  }
  const authFail = guardDashboardAuth(event, CORS_HEADERS);
  if (authFail) return authFail;
  if (event.httpMethod !== "GET") {
    return {
      statusCode: 405,
      headers: CORS_HEADERS,
      body: JSON.stringify({ error: "Method not allowed" })
    };
  }

  const target = parseSyncTarget(event.queryStringParameters?.target);
  const warehouse = parseWarehouseRegion(event.queryStringParameters?.warehouse);
  const config = buildConfig(target);
  try {
    assertConfig(config);
  } catch (err) {
    return {
      statusCode: 400,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        error: "config_incomplete",
        target,
        warehouse,
        message: String(err)
      })
    };
  }

  return runWithConfig(config, async () => {
    if (warehouse === "fr" && !isFrWarehouseSyncConfigured(getConfig())) {
      return {
        statusCode: 200,
        headers: CORS_HEADERS,
        body: JSON.stringify({
          error: "fr_not_configured",
          message:
            "Sync FR (MVG) non configurée : renseigner BYRD_FR_WAREHOUSE_ID et PROD_SHOPIFY_FR_LOCATION_ID (ou staging).",
          target,
          warehouse,
          frSyncConfigured: false,
          byrd: [],
          locationName: warehouseRegionLabel("fr"),
          shopify: [],
          comparison: [],
          stats: {
            byrdProductCount: 0,
            byrdUniqueSkuCount: 0,
            shopifyInventoryItemCount: 0,
            shopifyUniqueSkuCount: 0,
            commonSkuCount: 0
          }
        })
      };
    }

    const byrdStock: { sku: string; quantity: number; name?: string }[] = [];
    let shopifyStock: StockLevelItem[] = [];
    let locationName = warehouseRegionLabel(warehouse);

    try {
      if (isByrdConfigured()) {
        const products = await listByrdProducts();
        const cfg = getConfig();
        const wid = byrdWarehouseIdForRegion(cfg, warehouse);
        const mode = warehouse === "fr" ? "warehouse_managed_only" : "all_products";
        const selected = selectByrdStockForWarehouse(products, wid, {
          mode,
          allowlist: warehouse === "fr" ? cfg.byrd.frSkus : undefined,
        });
        for (const row of selected) {
          byrdStock.push({ sku: row.sku, quantity: row.quantity, name: row.name });
        }
      }
    } catch (err) {
      return {
        statusCode: 200,
        headers: CORS_HEADERS,
        body: JSON.stringify({
          error: "byrd_fetch_failed",
          message: String(err),
          target,
          warehouse,
          byrd: [],
          locationName,
          shopify: [],
          comparison: [],
          stats: {
            byrdProductCount: 0,
            byrdUniqueSkuCount: 0,
            shopifyInventoryItemCount: 0,
            shopifyUniqueSkuCount: 0,
            commonSkuCount: 0
          }
        })
      };
    }

    try {
      if (shopifyAuthConfigured(getConfig())) {
        const shopify = ShopifyService.forRegion(warehouse);
        locationName = await shopify.fetchLocationName(warehouseRegionLabel(warehouse));
        shopifyStock = await shopify.fetchInventoryLevelsForLocation();

        // FR : location partagée RAL+MVG — n’afficher que les SKU gérés MVG côté Shopify aussi,
        // pour ne pas noyer le tableau avec ~300 SKU merch RAL.
        if (warehouse === "fr") {
          const managed = new Set(byrdStock.map((b) => b.sku));
          shopifyStock = shopifyStock.filter(
            (s) => s.sku != null && managed.has(normalizeSku(s.sku)),
          );
        }
      }
    } catch (err) {
      const message = String(err);
      const byrdMapPartial = mergeQuantitiesBySku(
        byrdStock.map((b) => ({ sku: b.sku, quantity: b.quantity }))
      );
      const payload: Record<string, unknown> = {
        error: "shopify_fetch_failed",
        message,
        target,
        warehouse,
        byrd: byrdStock,
        locationName,
        shopify: [],
        comparison: byrdStock.map((b) => ({
          sku: b.sku,
          byrd: b.quantity,
          shopify: null,
          match: false,
          shopifyInventoryItemCount: 0,
          shopifyInventoryItems: [] as { inventoryItemGid: string; inventoryItemNumericId: string }[]
        })),
        stats: {
          byrdProductCount: byrdStock.length,
          byrdUniqueSkuCount: byrdMapPartial.size,
          shopifyInventoryItemCount: 0,
          shopifyUniqueSkuCount: 0,
          commonSkuCount: 0
        }
      };
      if (looksLikeShopifyUnauthorizedError(message)) {
        payload.hint = shopifyAdminAuthEnvHint(target);
      }
      return {
        statusCode: 200,
        headers: CORS_HEADERS,
        body: JSON.stringify(payload)
      };
    }

    const byrdMap = mergeQuantitiesBySku(
      byrdStock.map((b) => ({ sku: b.sku, quantity: b.quantity })),
    );
    const { quantities: shopifyMap, inventoryItemsBySku } =
      groupShopifyLevelsByNormalizedSku(shopifyStock);
    // FR : comparaison centrée sur les SKU Byrd MVG (pas l’union avec tout RAL).
    const allSkus =
      warehouse === "fr"
        ? new Set([...byrdMap.keys()])
        : new Set([...byrdMap.keys(), ...shopifyMap.keys()]);
    const comparison = Array.from(allSkus)
      .sort()
      .map((sku) => {
        const byrdQty = byrdMap.get(sku) ?? null;
        const shopifyQty = shopifyMap.get(sku) ?? null;
        const items = inventoryItemsBySku.get(sku) ?? [];
        const match =
          byrdQty !== null &&
          shopifyQty !== null &&
          (items.length > 1
            ? items.every((it) => it.quantity === byrdQty)
            : byrdQty === shopifyQty);
        const shopifyProductKind = aggregateProductKindForSku(items);
        return {
          sku,
          byrd: byrdQty,
          shopify: shopifyQty,
          match,
          shopifyProductKind,
          shopifyInventoryItemCount: items.length,
          shopifyInventoryItems: items.map((it) => ({
            inventoryItemGid: it.inventoryItemId,
            inventoryItemNumericId: shortShopifyInventoryItemGid(it.inventoryItemId),
            variantGid: it.variantGid ?? null,
            variantNumericId: it.variantNumericId ?? null,
            available: it.quantity,
            quantity: it.quantity,
            onHand: it.onHand ?? null,
            committed: it.committed ?? null,
            productKind: it.productKind ?? "simple"
          }))
        };
      });

    const cfg = getConfig();
    const locationId = shopifyLocationIdForRegion(cfg, warehouse as WarehouseRegion);

    const stats = {
      byrdProductCount: byrdStock.length,
      byrdUniqueSkuCount: byrdMap.size,
      shopifyInventoryItemCount: shopifyStock.length,
      shopifyUniqueSkuCount: shopifyMap.size,
      commonSkuCount: countCommonSkus(byrdMap.keys(), shopifyMap.keys())
    };

    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        target,
        warehouse,
        warehouseLabel: warehouseRegionLabel(warehouse),
        frSyncConfigured: isFrWarehouseSyncConfigured(cfg),
        byrd: byrdStock,
        shopify: shopifyStock,
        locationName,
        comparison,
        stats,
        debug: {
          byrdWarehouseId: byrdWarehouseIdForRegion(cfg, warehouse) || null,
          byrdStockCount: byrdStock.length,
          shopifyLocationGid: locationId ? `gid://shopify/Location/${locationId}` : null,
          shopifyAuthConfigured: shopifyAuthConfigured(cfg),
          shopifyStockCount: shopifyStock.length,
          byrdSample: byrdStock.slice(0, 10),
          shopifySample: shopifyStock.slice(0, 10)
        }
      })
    };
  });
};
