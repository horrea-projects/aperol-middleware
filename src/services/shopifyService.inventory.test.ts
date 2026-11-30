import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  INVENTORY_ADJUST_QUANTITIES_MUTATION,
  firstVariantFromInventoryItem,
  isChangeFromQuantityStaleError,
  newInventoryAdjustIdempotencyKey,
} from "./shopifyService";

describe("inventoryAdjustQuantities (API ≥ 2026-04)", () => {
  it("la mutation inclut @idempotent(key: $idempotencyKey)", () => {
    assert.match(
      INVENTORY_ADJUST_QUANTITIES_MUTATION,
      /@idempotent\s*\(\s*key:\s*\$idempotencyKey\s*\)/,
    );
    assert.match(
      INVENTORY_ADJUST_QUANTITIES_MUTATION,
      /\$idempotencyKey:\s*String!/,
    );
    assert.match(
      INVENTORY_ADJUST_QUANTITIES_MUTATION,
      /userErrors\s*\{\s*field\s+message\s+code\s*\}/,
    );
  });

  it("génère des clés d’idempotence uniques (UUID)", () => {
    const a = newInventoryAdjustIdempotencyKey();
    const b = newInventoryAdjustIdempotencyKey();
    assert.notEqual(a, b);
    assert.match(
      a,
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
  });

  it("détecte CHANGE_FROM_QUANTITY_STALE", () => {
    assert.equal(
      isChangeFromQuantityStaleError({
        field: ["changes", "0", "changeFromQuantity"],
        message: "The changeFromQuantity does not match",
        code: "CHANGE_FROM_QUANTITY_STALE",
      }),
      true,
    );
    assert.equal(
      isChangeFromQuantityStaleError({
        field: null,
        message: "Invalid inventory item",
        code: "INVALID_INVENTORY_ITEM",
      }),
      false,
    );
  });
});

describe("firstVariantFromInventoryItem (variants first:1)", () => {
  it("extrait la première variante de la connexion", () => {
    const v = firstVariantFromInventoryItem({
      variants: {
        edges: [
          {
            node: {
              id: "gid://shopify/ProductVariant/1",
              legacyResourceId: "1",
              product: null,
            },
          },
        ],
      },
    });
    assert.equal(v?.id, "gid://shopify/ProductVariant/1");
    assert.equal(v?.legacyResourceId, "1");
  });

  it("retourne null si aucune variante", () => {
    assert.equal(firstVariantFromInventoryItem({}), null);
    assert.equal(
      firstVariantFromInventoryItem({ variants: { edges: [] } }),
      null,
    );
  });
});
