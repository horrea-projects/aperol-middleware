import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  assertConfig,
  buildConfig,
  isFrWarehouseSyncConfigured,
  parseWarehouseRegion,
  shopifyAuthConfigured,
} from "./config";

const KEYS = [
  "PROD_SHOPIFY_STORE_DOMAIN",
  "PROD_SHOPIFY_CLIENT_ID",
  "PROD_SHOPIFY_CLIENT_SECRET",
  "PROD_SHOPIFY_UK_LOCATION_ID",
  "PROD_SHOPIFY_FR_LOCATION_ID",
  "BYRD_API_KEY",
  "BYRD_API_SECRET",
  "BYRD_WAREHOUSE_ID",
  "BYRD_FR_WAREHOUSE_ID",
  "BYRD_FR_SKUS",
  "STAGING_SHOPIFY_STORE_DOMAIN",
  "STAGING_SHOPIFY_UK_LOCATION_ID",
  "STAGING_SHOPIFY_FR_LOCATION_ID",
  "STAGING_SHOPIFY_CLIENT_ID",
  "STAGING_SHOPIFY_CLIENT_SECRET",
] as const;

const saved: Record<string, string | undefined> = {};

function stashEnv(): void {
  for (const k of KEYS) {
    saved[k] = process.env[k];
  }
}

function restoreEnv(): void {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
}

function setUkOnlyCoolifyEnv(): void {
  process.env.PROD_SHOPIFY_STORE_DOMAIN = "fanshopaperol.myshopify.com";
  process.env.PROD_SHOPIFY_CLIENT_ID = "client-id";
  process.env.PROD_SHOPIFY_CLIENT_SECRET = "client-secret";
  process.env.PROD_SHOPIFY_UK_LOCATION_ID = "114602508665";
  delete process.env.PROD_SHOPIFY_FR_LOCATION_ID;
  process.env.BYRD_API_KEY = "bk_test";
  process.env.BYRD_API_SECRET = "bs_test";
  process.env.BYRD_WAREHOUSE_ID = "7d9820f6-28d2-48ed-9ec9-5050d296d4d3";
  delete process.env.BYRD_FR_WAREHOUSE_ID;
  delete process.env.BYRD_FR_SKUS;
}

describe("rétrocompat Coolify — UK sans vars FR", () => {
  stashEnv();
  afterEach(() => {
    restoreEnv();
  });

  it("buildConfig + assertConfig OK sans BYRD_FR_* / FR location", () => {
    setUkOnlyCoolifyEnv();
    const cfg = buildConfig("prod");
    assert.doesNotThrow(() => assertConfig(cfg));
    assert.equal(cfg.shopify.ukLocationId, "114602508665");
    assert.equal(cfg.shopify.frLocationId, "");
    assert.equal(cfg.byrd.warehouseId, "7d9820f6-28d2-48ed-9ec9-5050d296d4d3");
    assert.equal(cfg.byrd.frWarehouseId, "");
    assert.equal(cfg.byrd.frSkus.size, 0);
    assert.equal(isFrWarehouseSyncConfigured(cfg), false);
    assert.equal(shopifyAuthConfigured(cfg), true);
  });

  it("FR configurée seulement si warehouse + location présents", () => {
    setUkOnlyCoolifyEnv();
    process.env.BYRD_FR_WAREHOUSE_ID = "fr-wh-uuid";
    // location manquante → toujours off
    assert.equal(isFrWarehouseSyncConfigured(buildConfig("prod")), false);

    process.env.PROD_SHOPIFY_FR_LOCATION_ID = "104720695673";
    const cfg = buildConfig("prod");
    assert.equal(isFrWarehouseSyncConfigured(cfg), true);
    assert.equal(cfg.shopify.frLocationId, "104720695673");
    assert.equal(cfg.byrd.frWarehouseId, "fr-wh-uuid");
  });

  it("parse BYRD_FR_SKUS allowlist", () => {
    setUkOnlyCoolifyEnv();
    process.env.BYRD_FR_WAREHOUSE_ID = "fr-wh";
    process.env.PROD_SHOPIFY_FR_LOCATION_ID = "104720695673";
    process.env.BYRD_FR_SKUS = "717001,717002,717005";
    const cfg = buildConfig("prod");
    assert.equal(cfg.byrd.frSkus.size, 3);
    assert.ok(cfg.byrd.frSkus.has("717001"));
  });
});

describe("parseWarehouseRegion", () => {
  it("accepte uk / fr / alias", () => {
    assert.equal(parseWarehouseRegion(undefined), "uk");
    assert.equal(parseWarehouseRegion("UK"), "uk");
    assert.equal(parseWarehouseRegion("fr"), "fr");
    assert.equal(parseWarehouseRegion("MVG"), "fr");
    assert.equal(parseWarehouseRegion("france"), "fr");
  });
});
