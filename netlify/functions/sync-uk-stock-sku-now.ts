import type { Handler } from "@netlify/functions";
import {
  assertConfig,
  buildConfig,
  isFrWarehouseSyncConfigured,
  parseSyncTarget,
  parseWarehouseRegion,
  runWithConfig,
  looksLikeShopifyUnauthorizedError,
  shopifyAdminAuthEnvHint
} from "../../src/config";
import { ShopifyService } from "../../src/services/shopifyService";
import { WmsService } from "../../src/services/wmsService";
import { guardDashboardAuth } from "../../src/utils/dashboardAuth";
import { logger } from "../../src/utils/logger";
import { bindNetlifyBlobsForLambda } from "../../src/utils/netlifyBlobsLambda";
import { sendSlackRunReport } from "../../src/utils/slack";
import {
  groupShopifyLevelsByNormalizedSku,
  normalizeSku,
  shortShopifyInventoryItemGid
} from "../../src/utils/skuNormalize";
import { loadSyncExclusionsSetForTarget } from "../../src/utils/syncExclusionsStore";
import { warehouseRegionLabel } from "../../src/utils/warehouseStock";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Cookie",
  "Content-Type": "application/json"
};

export const handler: Handler = async (event) => {
  bindNetlifyBlobsForLambda(event);
  const authFail = guardDashboardAuth(event, CORS_HEADERS);
  if (authFail) return authFail;

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: CORS_HEADERS, body: "" };
  }
  if (event.httpMethod !== "POST" && event.httpMethod !== "GET") {
    return { statusCode: 405, headers: CORS_HEADERS, body: JSON.stringify({ error: "Method not allowed" }) };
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
      body: JSON.stringify({ error: "config_incomplete", target, warehouse, message: String(err) })
    };
  }

  const sku = normalizeSku(String(event.queryStringParameters?.sku ?? ""));
  const dryRun = String(event.queryStringParameters?.dryRun ?? "true").toLowerCase() === "true";

  if (!sku) {
    return { statusCode: 400, headers: CORS_HEADERS, body: JSON.stringify({ error: "missing_sku" }) };
  }

  if (warehouse === "fr" && !isFrWarehouseSyncConfigured(config)) {
    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        target,
        warehouse,
        sku,
        skipped: true,
        reason: "fr_not_configured",
        message:
          "Sync FR non configurée (BYRD_FR_WAREHOUSE_ID + PROD_SHOPIFY_FR_LOCATION_ID).",
      }),
    };
  }

  if (warehouse === "fr" && config.byrd.frSkus.size > 0 && !config.byrd.frSkus.has(sku)) {
    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        target,
        warehouse,
        sku,
        skipped: true,
        reason: "sku_not_in_fr_allowlist",
        message:
          "Ce SKU n’est pas dans BYRD_FR_SKUS — refusé pour protéger les stocks RAL sur la location partagée.",
      }),
    };
  }

  const uiExcludedSkus = await loadSyncExclusionsSetForTarget(target);
  const allExcludedSkus = new Set([...config.sync.excludedSkus, ...uiExcludedSkus]);
  if (allExcludedSkus.has(sku)) {
    return {
      statusCode: 200,
      headers: CORS_HEADERS,
      body: JSON.stringify({
        target,
        warehouse,
        sku,
        skipped: true,
        reason: "sku_excluded_from_sync",
        message: "Ce SKU est exclu de la synchronisation.",
      }),
    };
  }

  return runWithConfig(config, async () => {
    const startedAt = Date.now();
    const runId = `stock-test-sku:${warehouse}:${target}:${Date.now()}`;
    try {
      const wms = new WmsService();
      const shopify = ShopifyService.forRegion(warehouse);
      const locationName = await shopify.fetchLocationName(warehouseRegionLabel(warehouse));

      logger.info("stock_test_sku_started", { target, warehouse, runId, sku, dryRun });

      const desired = (await wms.fetchStockForRegionSku(sku, warehouse)).quantity;
      const levels = await shopify.fetchInventoryLevelsForLocation();
      const { quantities, inventoryItemsBySku } =
        groupShopifyLevelsByNormalizedSku(levels);
      const norm = normalizeSku(sku);
      const current = quantities.get(norm) ?? 0;
      const delta = desired - current;
      const shopifyInventoryItems = (inventoryItemsBySku.get(norm) ?? []).map(
        (it) => ({
          inventoryItemGid: it.inventoryItemId,
          inventoryItemNumericId: shortShopifyInventoryItemGid(it.inventoryItemId),
          variantGid: it.variantGid ?? null,
          variantNumericId: it.variantNumericId ?? null,
          available: it.quantity,
          quantity: it.quantity,
          onHand: it.onHand ?? null,
          committed: it.committed ?? null,
          productKind: it.productKind ?? "simple"
        })
      );

      if (delta === 0) {
        logger.info("stock_test_sku_no_change", { target, runId, sku, desired, current });
        await sendSlackRunReport(`[OK] test stock SKU ${sku} (${target}) — aucun changement`, {
          target,
          runId,
          sku,
          desired,
          current,
          delta,
          dryRun
        });
        return {
          statusCode: 200,
          headers: CORS_HEADERS,
          body: JSON.stringify({
            target,
            warehouse,
            runId,
            sku: norm,
            desired,
            current,
            delta,
            dryRun,
            locationName,
            skipped: true,
            shopifyInventoryItems
          })
        };
      }

      if (dryRun) {
        logger.info("stock_test_sku_dry_run", { target, warehouse, runId, sku, desired, current, delta });
        await sendSlackRunReport(`[DRY-RUN] test stock SKU ${sku} (${warehouse}/${target}) — delta=${delta}`, {
          target,
          warehouse,
          runId,
          sku,
          desired,
          current,
          delta
        });
        return {
          statusCode: 200,
          headers: CORS_HEADERS,
          body: JSON.stringify({
            target,
            warehouse,
            runId,
            sku: norm,
            desired,
            current,
            delta,
            dryRun,
            locationName,
            skipped: false,
            shopifyInventoryItems
          })
        };
      }

      const firstAtLocation = inventoryItemsBySku.get(norm)?.[0];
      let inventoryItemId = firstAtLocation?.inventoryItemId;
      let changeFromQuantity = firstAtLocation?.quantity ?? 0;
      if (!inventoryItemId) {
        const fb = await shopify.fetchInventoryItemsBySkus([norm]);
        inventoryItemId = fb.get(norm) ?? "";
        // Absent des niveaux UK : même hypothèse que la sync (available = 0).
        changeFromQuantity = 0;
      }
      if (!inventoryItemId) {
        return {
          statusCode: 200,
          headers: CORS_HEADERS,
          body: JSON.stringify({
            error: "no_inventory_item",
            message: `Aucun article d’inventaire Shopify pour ce SKU à la location ${warehouseRegionLabel(warehouse)}.`,
            target,
            warehouse,
            runId,
            sku: norm,
            desired,
            current,
            delta,
            shopifyInventoryItems
          })
        };
      }
      const summary = await shopify.adjustInventoryLevels([
        { sku: norm, quantity: delta, inventoryItemId, changeFromQuantity }
      ]);
      const currentAfter = await shopify.fetchInventoryQuantityForLocationSku(norm);
      const deltaAfter = desired - currentAfter;

      logger.info("stock_test_sku_completed", { target, runId, sku, desired, current, delta, summary });

      await sendSlackRunReport(`[ALERTE?] test stock SKU ${sku} (${target}) terminé`, {
        target,
        runId,
        sku,
        desired,
        current,
        delta,
        currentAfter,
        deltaAfter,
        summary,
        durationSec: Math.round((Date.now() - startedAt) / 1000)
      });

      return {
        statusCode: 200,
        headers: CORS_HEADERS,
        body: JSON.stringify({
          target,
          warehouse,
          runId,
          sku: norm,
          desired,
          current,
          delta,
          currentAfter,
          deltaAfter,
          dryRun: false,
          locationName,
          shopifyInventoryItems,
          summary
        })
      };
    } catch (err) {
      const message = String(err);
      const payload: any = {
        error: "stock_test_sku_failed",
        target,
        runId,
        message
      };
      if (looksLikeShopifyUnauthorizedError(message)) {
        payload.hint = shopifyAdminAuthEnvHint(target);
      }

      logger.error("stock_test_sku_error", { target, runId, sku, error: message });
      await sendSlackRunReport(`[ALERTE] test stock SKU ${sku} (${target}) — erreur`, { target, runId, sku, error: message });

      return { statusCode: 500, headers: CORS_HEADERS, body: JSON.stringify(payload) };
    }
  });
};

