import { browserAliExpressUrl, canonicalAliExpressUrl, listingPriceStatus, PRICE_STALE_MS, type PagePrice } from "./supplier-price.ts";
import { aliExpressProductId, describeBrowserStock, describeStock, listingVariantId, STOCK_STALE_MS, supplierVariantPrice, type BrowserStock, type SupplierResult } from "./supplier-stock.ts";

export type SupplierListing = {
  id?: unknown;
  __rowId?: unknown;
  title?: unknown;
  source?: unknown;
  sourceUrl?: unknown;
  aliExpressVariant?: unknown;
  supplierPrice?: unknown;
  supplierPriceObserved?: unknown;
  supplierPriceObservedAt?: unknown;
};

export type BrowserOffer = PagePrice & { stock?: BrowserStock };

export type SupplierSnapshot = {
  products: Record<string, SupplierResult>;
  pages: Record<string, PagePrice>;
  browserPages?: Record<string, BrowserOffer>;
  checkedAt: number;
};

export function isAliExpressListing(row: SupplierListing) {
  return !!aliExpressProductId(row.sourceUrl) || !!browserAliExpressUrl(row.sourceUrl) || String(row.source ?? "").toLowerCase().replace(/\s/g, "") === "aliexpress";
}

export function supplierListingStatus(row: SupplierListing, snapshot: SupplierSnapshot, now: number) {
  const productId = aliExpressProductId(row.sourceUrl);
  const product = productId ? snapshot.products[productId] : undefined;
  const variantId = listingVariantId(productId, row.aliExpressVariant);
  const url = canonicalAliExpressUrl(row.sourceUrl);
  const productPrice = supplierVariantPrice(product, variantId);
  const fresh = product && now - product.checkedAt < PRICE_STALE_MS;
  // Storefront markup describes the default offer and may represent another variant.
  const page = url && !variantId && (!fresh || !product || product.state === "unknown") ? snapshot.pages[url] : undefined;
  const browserUrl = browserAliExpressUrl(row.sourceUrl);
  const browser = browserUrl && !variantId ? snapshot.browserPages?.[browserUrl] : undefined;
  const freshBrowserStock = browser && now - browser.checkedAt < STOCK_STALE_MS;
  const freshApiStock = product && product.state !== "unknown" && now - product.checkedAt < STOCK_STALE_MS;
  const stock = browser?.stock && (freshBrowserStock && browser.stock.state !== "unknown" || !freshApiStock)
    ? describeBrowserStock(browser.stock, browser.checkedAt, now)
    : describeStock(productId, product, variantId, now);
  const currentBrowserPrice = browser && browser.cents !== null && now - browser.checkedAt < PRICE_STALE_MS ? browser : undefined;
  const observation: PagePrice | undefined = currentBrowserPrice ?? (fresh && productPrice !== undefined
    ? { cents: productPrice, checkedAt: product.checkedAt, source: "AliExpress price" }
    : page ?? browser ?? (product ? { cents: productPrice ?? null, checkedAt: product.checkedAt } : undefined));
  const price = listingPriceStatus(row.supplierPrice, row.supplierPriceObserved, observation, now, row.supplierPriceObservedAt);
  const variants = product?.state === "reported" && fresh ? product.variants : [];
  return { productId, variantId, variants, price, stock, purchaseLimit: freshBrowserStock ? browser.stock?.purchaseLimit : undefined };
}
