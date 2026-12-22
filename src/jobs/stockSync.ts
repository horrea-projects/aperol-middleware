import {
  ShopifyService,
  type InventoryAdjustInput,
  type StockAdjustLine,
} from "../services/shopifyService";
import {
  getConfig,
  isFrWarehouseSyncConfigured,
  shopifyLocationIdForRegion,
  byrdWarehouseIdForRegion,
} from "../config";
import { WmsService } from "../services/wmsService";
import { logger } from "../utils/logger";
import { isByrdConfigured } from "../services/byrdClient";
import {
  groupShopifyLevelsByNormalizedSku,
  mergeQuantitiesBySku,
  normalizeSku,
} from "../utils/skuNormalize";
import { loadSyncExclusionsSetForTarget } from "../utils/syncExclusionsStore";
import {
  warehouseRegionLabel,
  type WarehouseRegion,
} from "../utils/warehouseStock";

export interface StockSyncResult {
  processedSkus: number;
  appliedItems: number;
  userErrors: number;
  skippedMissingItemId: number;
  mode: "byrd" | "generic";
  /** Détail par SKU (produit / variante) pour les ajustements de stock. */
  lines: StockAdjustLine[];
  region: WarehouseRegion;
  warehouseId: string | null;
  locationId: string | null;
  /** True si la région n’a pas été exécutée (ex. FR non configurée). */
  skipped?: boolean;
  skipReason?: string;
}

/** Résultat agrégé UK (+ FR si configuré) pour un run complet. */
export interface MultiWarehouseStockSyncResult {
  processedSkus: number;
  appliedItems: number;
  userErrors: number;
  skippedMissingItemId: number;
  mode: "byrd" | "generic";
  lines: StockAdjustLine[];
  warehouses: StockSyncResult[];
  uk: StockSyncResult;
  fr: StockSyncResult;
}

function emptySkippedResult(
  region: WarehouseRegion,
  reason: string,
): StockSyncResult {
  return {
    processedSkus: 0,
    appliedItems: 0,
    userErrors: 0,
    skippedMissingItemId: 0,
    mode: isByrdConfigured() ? "byrd" : "generic",
    lines: [],
    region,
    warehouseId: null,
    locationId: null,
    skipped: true,
    skipReason: reason,
  };
}

/**
 * Sync stock Byrd → Shopify pour une région (UK ou FR).
 * FR : uniquement SKU gérés MVG (voir `selectByrdStockForWarehouse`).
 */
export async function runStockSyncForRegion(
  region: WarehouseRegion = "uk",
): Promise<StockSyncResult> {
  const config = getConfig();
  const label = warehouseRegionLabel(region);

  if (region === "fr" && !isFrWarehouseSyncConfigured(config)) {
    logger.info("stock_sync_skipped", {
      region,
      reason: "fr_not_configured",
      message:
        "BYRD_FR_WAREHOUSE_ID et/ou PROD_SHOPIFY_FR_LOCATION_ID (ou staging) absents — FR ignoré",
    });
    return emptySkippedResult(region, "fr_not_configured");
  }

  logger.info("stock_sync_started", { region, label });

  const wms = new WmsService();
  const shopify = ShopifyService.forRegion(region);
  const envExcludedSkus = config.sync.excludedSkus;
  const uiExcludedSkus = await loadSyncExclusionsSetForTarget(config.target);
  const excludedSkus = new Set([...envExcludedSkus, ...uiExcludedSkus]);

  const warehouseId = byrdWarehouseIdForRegion(config, region) || null;
  const locationId = shopifyLocationIdForRegion(config, region) || null;

  const wmsItems = await wms.fetchStockForRegion(region);
  const wmsItemsFiltered = wmsItems.filter(
    (i) => !excludedSkus.has(normalizeSku(i.sku)),
  );
  if (wmsItemsFiltered.length === 0) {
    logger.info("stock_sync_completed", { region, processed: 0 });
    return {
      processedSkus: 0,
      appliedItems: 0,
      userErrors: 0,
      skippedMissingItemId: 0,
      mode: isByrdConfigured() ? "byrd" : "generic",
      lines: [],
      region,
      warehouseId,
      locationId,
    };
  }

  const wmsMerged = mergeQuantitiesBySku(
    wmsItemsFiltered.map((i) => ({ sku: i.sku, quantity: i.quantity })),
  );

  // Lecture des niveaux à la location cible uniquement.
  // Pour FR : on ne boucle que sur les SKU WMS sélectionnés (MVG), jamais sur tout le stock RAL.
  const levels = await shopify.fetchInventoryLevelsForLocation();
  const { inventoryItemsBySku } = groupShopifyLevelsByNormalizedSku(levels);

  const toApply: InventoryAdjustInput[] = [];
  const mode: "byrd" | "generic" = isByrdConfigured() ? "byrd" : "generic";

  const needFallback: string[] = [];
  for (const [sku, wmsQty] of wmsMerged) {
    const shopItems = inventoryItemsBySku.get(sku) ?? [];
    if (shopItems.length === 0) {
      needFallback.push(sku);
      continue;
    }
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
  if (needFallback.length > 0) {
    const fb = await shopify.fetchInventoryItemsBySkus(needFallback);
    for (const sku of needFallback) {
      const wmsQty = wmsMerged.get(sku)!;
      const iid = fb.get(sku);
      if (!iid) continue;
      toApply.push({
        sku,
        quantity: wmsQty,
        inventoryItemId: iid,
        changeFromQuantity: 0,
      });
    }
  }
  if (toApply.length === 0) {
    logger.info("stock_sync_completed", { region, processed: 0, reason: "no_delta" });
    return {
      processedSkus: wmsMerged.size,
      appliedItems: 0,
      userErrors: 0,
      skippedMissingItemId: 0,
      mode,
      lines: [],
      region,
      warehouseId,
      locationId,
    };
  }

  const summary = await shopify.adjustInventoryLevels(toApply);
  const lines: StockAdjustLine[] = summary.lines.map((l) => ({
    ...l,
    region,
  }));

  logger.info("stock_sync_completed", { region, processed: toApply.length, summary });
  return {
    processedSkus: wmsMerged.size,
    appliedItems: summary.adjusted,
    userErrors: summary.userErrors,
    skippedMissingItemId: summary.skippedMissingItemId,
    mode,
    lines,
    region,
    warehouseId,
    locationId,
  };
}

/** Sync UK seule (rétrocompat). */
export async function runStockSync(): Promise<StockSyncResult> {
  return runStockSyncForRegion("uk");
}

/**
 * Sync multi-entrepôts : UK toujours, FR (MVG) si configuré.
 * Un échec FR n’empêche pas l’enregistrement du résultat UK (Promise.allSettled).
 */
export async function runMultiWarehouseStockSync(): Promise<MultiWarehouseStockSyncResult> {
  const ukRes = await runStockSyncForRegion("uk");

  let frRes: StockSyncResult;
  try {
    frRes = await runStockSyncForRegion("fr");
  } catch (err) {
    logger.error("stock_sync_fr_failed", { error: String(err) });
    frRes = {
      ...emptySkippedResult("fr", "fr_sync_error"),
      userErrors: 1,
      lines: [],
      skipped: true,
      skipReason: `fr_sync_error: ${String(err)}`,
    };
  }

  const warehouses = [ukRes, frRes];
  return {
    processedSkus: ukRes.processedSkus + (frRes.skipped ? 0 : frRes.processedSkus),
    appliedItems: ukRes.appliedItems + frRes.appliedItems,
    userErrors: ukRes.userErrors + frRes.userErrors,
    skippedMissingItemId:
      ukRes.skippedMissingItemId + frRes.skippedMissingItemId,
    mode: ukRes.mode,
    lines: [...ukRes.lines, ...frRes.lines],
    warehouses,
    uk: ukRes,
    fr: frRes,
  };
}
