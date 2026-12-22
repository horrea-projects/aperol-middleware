import { normalizeSku } from "./skuNormalize";

/** Entrepôt Byrd / marché synchronisé par le middleware. */
export type WarehouseRegion = "uk" | "fr";

export interface ByrdStockByWarehouse {
  available?: number;
  physical?: number;
  reserved?: number;
  unavailable?: number;
}

export interface ByrdProductStockSource {
  sku?: string | null;
  name?: string;
  stocksByWarehouse?: Record<string, ByrdStockByWarehouse>;
}

export interface WarehouseStockItem {
  sku: string;
  quantity: number;
  name?: string;
}

/**
 * Mode de sélection des SKU Byrd pour un entrepôt :
 * - `all_products` : comportement historique UK — tous les produits, qty=0 si absent de l’entrepôt.
 * - `warehouse_managed_only` : **sécurité FR (MVG)** — uniquement les SKU gérés par cet entrepôt
 *   (clé présente dans `stocksByWarehouse`, ou allowlist explicite). Ne jamais inclure les SKU
 *   d’un autre entrepôt (ex. RAL Allemagne) sur une location Shopify partagée.
 */
export type WarehouseSkuSelectionMode = "all_products" | "warehouse_managed_only";

export interface SelectWarehouseStockOptions {
  mode: WarehouseSkuSelectionMode;
  /**
   * Allowlist normalisée. Si non vide en mode `warehouse_managed_only`,
   * seuls ces SKU sont synchronisés (même qty 0).
   */
  allowlist?: Set<string>;
}

function availableAtWarehouse(
  stocks: Record<string, ByrdStockByWarehouse>,
  warehouseId: string,
): number {
  return stocks[warehouseId]?.available ?? 0;
}

function isManagedAtWarehouse(
  stocks: Record<string, ByrdStockByWarehouse>,
  warehouseId: string,
): boolean {
  return Object.prototype.hasOwnProperty.call(stocks, warehouseId);
}

/**
 * Sélectionne les lignes de stock Byrd pour un entrepôt, selon le mode de sécurité.
 * Fonction pure — testable sans API.
 */
export function selectByrdStockForWarehouse(
  products: ByrdProductStockSource[],
  warehouseId: string,
  options: SelectWarehouseStockOptions,
): WarehouseStockItem[] {
  const wid = (warehouseId ?? "").trim();
  const allowlist = options.allowlist;
  const hasAllowlist = !!allowlist && allowlist.size > 0;
  const items: WarehouseStockItem[] = [];

  if (options.mode === "warehouse_managed_only" && hasAllowlist) {
    const bySku = new Map<string, ByrdProductStockSource>();
    for (const p of products) {
      const sku = normalizeSku(p.sku);
      if (!sku) continue;
      bySku.set(sku, p);
    }
    for (const raw of allowlist!) {
      const sku = normalizeSku(raw);
      if (!sku) continue;
      const p = bySku.get(sku);
      const stocks = p?.stocksByWarehouse ?? {};
      const quantity = wid ? availableAtWarehouse(stocks, wid) : 0;
      items.push({ sku, quantity, name: p?.name });
    }
    return items;
  }

  for (const p of products) {
    const sku = normalizeSku(p.sku);
    if (!sku) continue;
    const stocks = p.stocksByWarehouse ?? {};

    if (options.mode === "warehouse_managed_only") {
      if (!wid || !isManagedAtWarehouse(stocks, wid)) continue;
      items.push({
        sku,
        quantity: availableAtWarehouse(stocks, wid),
        name: p.name,
      });
      continue;
    }

    // all_products (UK) — comportement historique
    let quantity = 0;
    if (wid) {
      quantity = availableAtWarehouse(stocks, wid);
    } else {
      const anyKey = Object.keys(stocks)[0];
      quantity = anyKey ? (stocks[anyKey]?.available ?? 0) : 0;
    }
    items.push({ sku, quantity, name: p.name });
  }

  return items;
}

/** Parse CSV d’SKU (env `BYRD_FR_SKUS`, etc.). */
export function parseSkuAllowlistCsv(raw: string | undefined | null): Set<string> {
  const set = new Set<string>();
  if (raw == null || String(raw).trim() === "") return set;
  for (const part of String(raw).split(",")) {
    const sku = normalizeSku(part);
    if (sku) set.add(sku);
  }
  return set;
}

export function warehouseRegionLabel(region: WarehouseRegion): string {
  return region === "fr" ? "FR (MVG)" : "UK";
}
