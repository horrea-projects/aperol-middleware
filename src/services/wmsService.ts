import {
  byrdWarehouseIdForRegion,
  getConfig,
  isFrWarehouseSyncConfigured,
} from "../config";
import { httpRequest } from "../utils/http";
import { logger } from "../utils/logger";
import type { WmsStockItem } from "./shopifyService";
import { fetchByrdStockForSku, isByrdConfigured, listByrdProducts } from "./byrdClient";
import { normalizeSku } from "../utils/skuNormalize";
import {
  selectByrdStockForWarehouse,
  type WarehouseRegion,
  type WarehouseSkuSelectionMode,
} from "../utils/warehouseStock";

function selectionModeForRegion(region: WarehouseRegion): WarehouseSkuSelectionMode {
  // FR (MVG) sur location Shopify partagée avec RAL : uniquement SKU gérés MVG.
  return region === "fr" ? "warehouse_managed_only" : "all_products";
}

export class WmsService {
  /**
   * Récupère le stock pour un entrepôt (UK par défaut).
   * Si Byrd est configuré: utilise l’API Byrd (stocksByWarehouse).
   * Sinon: appelle l’endpoint WMS générique (WMS_BASE_URL + WMS_API_KEY).
   */
  async fetchStockForRegion(region: WarehouseRegion = "uk"): Promise<WmsStockItem[]> {
    if (isByrdConfigured()) {
      return this.fetchStockFromByrd(region);
    }
    return this.fetchStockFromGenericWms(region);
  }

  /** @deprecated Utiliser `fetchStockForRegion("uk")`. */
  async fetchStockForUk(): Promise<WmsStockItem[]> {
    return this.fetchStockForRegion("uk");
  }

  /** Variante utilitaire pour tester un SKU précis. */
  async fetchStockForRegionSku(
    sku: string,
    region: WarehouseRegion = "uk",
  ): Promise<WmsStockItem> {
    if (isByrdConfigured()) {
      if (region === "fr") {
        const cfg = getConfig();
        if (!isFrWarehouseSyncConfigured(cfg)) {
          return { sku, quantity: 0 };
        }
        const allow = cfg.byrd.frSkus;
        if (allow.size > 0 && !allow.has(normalizeSku(sku))) {
          return { sku, quantity: 0 };
        }
      }
      const b = await fetchByrdStockForSku(sku, region);
      return { sku, quantity: b.quantity };
    }

    const all = await this.fetchStockForRegion(region);
    const found = all.find((i) => i.sku === sku);
    return { sku, quantity: found?.quantity ?? 0 };
  }

  /** @deprecated Utiliser `fetchStockForRegionSku(sku, "uk")`. */
  async fetchStockForUkSku(sku: string): Promise<WmsStockItem> {
    return this.fetchStockForRegionSku(sku, "uk");
  }

  private async fetchStockFromByrd(region: WarehouseRegion): Promise<WmsStockItem[]> {
    try {
      const cfg = getConfig();
      if (region === "fr" && !isFrWarehouseSyncConfigured(cfg)) {
        logger.info("byrd_fr_stock_fetch_skipped", {
          reason: "fr_warehouse_or_location_not_configured",
        });
        return [];
      }

      const products = await listByrdProducts();
      const warehouseId = byrdWarehouseIdForRegion(cfg, region);
      const mode = selectionModeForRegion(region);
      const allowlist = region === "fr" ? cfg.byrd.frSkus : undefined;

      const items = selectByrdStockForWarehouse(products, warehouseId, {
        mode,
        allowlist,
      });

      logger.info("byrd_stock_selected", {
        region,
        warehouseId: warehouseId || null,
        mode,
        allowlistSize: allowlist?.size ?? 0,
        productCount: products.length,
        selectedSkuCount: items.length,
      });

      return items.map((i) => ({ sku: i.sku, quantity: i.quantity }));
    } catch (err) {
      logger.error("byrd_stock_fetch_error", { region, error: String(err) });
      return [];
    }
  }

  private async fetchStockFromGenericWms(region: WarehouseRegion): Promise<WmsStockItem[]> {
    try {
      const wh = region === "fr" ? "FR" : "UK";
      const url = `${getConfig().wms.baseUrl}/stock?warehouse=${wh}`;
      const data = await httpRequest<{ items: { sku: string; quantity: number }[] }>(url, {
        headers: { "X-API-Key": getConfig().wms.apiKey }
      });
      return (data.items ?? []).map((i) => ({ sku: i.sku, quantity: i.quantity }));
    } catch (err) {
      logger.error("wms_stock_fetch_error", { region, error: String(err) });
      return [];
    }
  }
}
