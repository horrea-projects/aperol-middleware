import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SHOPIFY_API_VERSION,
  resolveShopifyApiVersion,
  shopifyAdminGraphqlPath,
} from "./shopifyApiVersion";

describe("resolveShopifyApiVersion", () => {
  it("défaut 2026-10 si absent", () => {
    assert.equal(resolveShopifyApiVersion({}), DEFAULT_SHOPIFY_API_VERSION);
    assert.equal(resolveShopifyApiVersion({ SHOPIFY_API_VERSION: "" }), "2026-10");
    assert.equal(
      resolveShopifyApiVersion({ SHOPIFY_API_VERSION: "   " }),
      "2026-10",
    );
  });

  it("accepte une version YYYY-MM valide", () => {
    assert.equal(
      resolveShopifyApiVersion({ SHOPIFY_API_VERSION: "2026-04" }),
      "2026-04",
    );
    assert.equal(
      resolveShopifyApiVersion({ SHOPIFY_API_VERSION: "2026-10" }),
      "2026-10",
    );
  });

  it("ignore les valeurs mal formées", () => {
    assert.equal(
      resolveShopifyApiVersion({ SHOPIFY_API_VERSION: "unstable" }),
      "2026-10",
    );
    assert.equal(
      resolveShopifyApiVersion({ SHOPIFY_API_VERSION: "2024-10" }),
      "2024-10",
    );
    assert.equal(
      resolveShopifyApiVersion({ SHOPIFY_API_VERSION: "v2026-10" }),
      "2026-10",
    );
  });

  it("construit le chemin GraphQL", () => {
    assert.equal(
      shopifyAdminGraphqlPath({ SHOPIFY_API_VERSION: "2026-10" }),
      "/admin/api/2026-10/graphql.json",
    );
  });
});
