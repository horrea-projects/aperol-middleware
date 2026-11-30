/** Version Admin API Shopify par défaut (exigence ≥ 2026-04 avant 2027-01-01). */
export const DEFAULT_SHOPIFY_API_VERSION = "2026-10";

/**
 * Lit `SHOPIFY_API_VERSION` (ex. `2026-10`). Chaîne vide / absente → défaut.
 * Accepte `YYYY-MM` uniquement.
 */
export function resolveShopifyApiVersion(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = (env.SHOPIFY_API_VERSION ?? "").trim();
  if (!raw) return DEFAULT_SHOPIFY_API_VERSION;
  if (!/^\d{4}-\d{2}$/.test(raw)) {
    return DEFAULT_SHOPIFY_API_VERSION;
  }
  return raw;
}

/** Chemin GraphQL Admin pour la version résolue. */
export function shopifyAdminGraphqlPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return `/admin/api/${resolveShopifyApiVersion(env)}/graphql.json`;
}
