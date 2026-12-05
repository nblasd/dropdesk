import { usdAmountCents } from "./supplier-price.ts";

export type SupplierVariant = { id: string; label: string; stock: number | null; available?: boolean; priceCents?: number };
export type SupplierResult = {
  state: "reported" | "unavailable" | "unknown";
  checkedAt: number;
  variants: SupplierVariant[];
};
export type BrowserStock = {
  state: "available" | "out-of-stock" | "unavailable" | "unknown";
  quantity?: number;
  purchaseLimit?: number;
};
type StockStatus = { label: string; attention: boolean; alert?: boolean };

export const STOCK_STALE_MS = 4 * 60 * 60 * 1000;
export const STOCK_BATCH_SIZE = 25;
export const validProductId = (id: unknown): id is string => typeof id === "string" && /^\d{8,18}$/.test(id);
export const validDestination = (value: unknown): value is string => typeof value === "string" && /^[A-Z]{2}$/.test(value);

export function aliExpressProductId(input: unknown): string | null {
  if (typeof input !== "string") return null;
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        !/^(?:[a-z0-9-]+\.)*aliexpress\.(?:com|us)$/i.test(url.hostname)) return null;
    const match = url.pathname.match(/^\/item\/(\d{8,18})\.html\/?$/i);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

type Entry = Record<string, unknown>;
const object = (value: unknown): Entry => value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {};
const array = (value: unknown, key: string): unknown[] => {
  if (Array.isArray(value)) return value;
  const wrapped = object(value)[key];
  return Array.isArray(wrapped) ? wrapped : wrapped && typeof wrapped === "object" ? [wrapped] : [];
};
const string = (value: unknown) => typeof value === "string" ? value.trim() : "";
const identifier = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) ? String(value) : string(value);

export function parseBrowserStock(value: unknown): BrowserStock | undefined {
  const { state, quantity, purchaseLimit } = object(value);
  if (state !== "available" && state !== "out-of-stock" && state !== "unavailable" && state !== "unknown") return undefined;
  const positiveCount = (count: unknown): count is number => typeof count === "number" && Number.isSafeInteger(count) && count > 0 && count <= 9_999_999;
  return {
    state,
    ...(state === "available" && positiveCount(quantity) ? { quantity } : {}),
    ...(positiveCount(purchaseLimit) ? { purchaseLimit } : {}),
  };
}

export function parseSupplierResult(payload: unknown, destination: string, checkedAt: number, requestedId?: string): SupplierResult {
  const unresolved: SupplierResult = { state: "unknown", checkedAt, variants: [] };
  const root = object(payload);
  if (root.error_response) return unresolved;
  const envelope = object(root.aliexpress_ds_product_get_response);
  const result = object(envelope.result);
  const base = object(result.ae_item_base_info_dto);
  if (Object.keys(base).length === 0) return unresolved;
  if (requestedId) {
    const productId = identifier(base.product_id);
    const converter = object(result.product_id_converter_result);
    let regionIds = object(converter.sub_product_id);
    if (typeof converter.sub_product_id === "string") {
      try { regionIds = object(JSON.parse(converter.sub_product_id)); } catch { /* Not a usable regional mapping. */ }
    }
    const mainId = identifier(converter.main_product_id);
    const regionId = identifier(regionIds[destination]);
    const matchesRegion = (productId === mainId && requestedId === regionId) || (productId === regionId && requestedId === mainId);
    if (!productId || (productId !== requestedId && !matchesRegion)) return unresolved;
  }
  const status = string(base.product_status_type).toLowerCase();
  if (["offline", "notonselling", "expired", "deleted"].includes(status)) return { ...unresolved, state: "unavailable" };
  const logistics = object(result.logistics_info_dto);
  if (string(logistics.ship_to_country).toUpperCase() !== destination || status !== "onselling") return unresolved;
  const variants: SupplierVariant[] = [];
  const seen = new Set<string>();
  for (const entry of array(result.ae_item_sku_info_dtos, "ae_item_sku_info_d_t_o")) {
    const sku = object(entry);
    const id = identifier(sku.id) || identifier(sku.sku_id) || string(sku.sku_code);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const properties = array(sku.ae_sku_property_dtos, "ae_sku_property_d_t_o").map((value) => {
      const property = object(value);
      return string(property.property_value_definition_name) || string(property.sku_property_value);
    }).filter(Boolean);
    const quantities = [sku.sku_available_stock, sku.ipm_sku_stock].map((raw) =>
      typeof raw === "number" || /^\d+$/.test(string(raw)) ? Number(raw) : NaN,
    );
    const quantity = quantities.find((value) => Number.isSafeInteger(value) && value >= 0);
    const stockFlag = String(sku.sku_stock).toLowerCase();
    const stock = quantity ?? (stockFlag === "false" ? 0 : null);
    const currency = (string(sku.currency_code) || string(base.currency_code)).toUpperCase();
    const offer = sku.offer_sale_price;
    const price = currency === "USD" ? usdAmountCents(offer == null || offer === "" ? sku.sku_price : offer) : null;
    variants.push({
      id, label: properties.join(" / ") || string(sku.sku_code) || id, stock,
      ...(stock === null && stockFlag === "true" ? { available: true } : {}),
      ...(price !== null && price > 0 ? { priceCents: price } : {}),
    });
  }
  return variants.length ? { state: "reported", checkedAt, variants } : unresolved;
}

export function listingVariantId(productId: string | null, mapping: unknown) {
  const prefix = `${productId}|`;
  return productId && typeof mapping === "string" && mapping.startsWith(prefix) ? mapping.slice(prefix.length) : "";
}

export function supplierVariantPrice(result: SupplierResult | undefined, variantId: string) {
  if (result?.state !== "reported") return undefined;
  if (variantId) return result.variants.find((variant) => variant.id === variantId)?.priceCents;
  const price = result.variants[0]?.priceCents;
  return result.variants.every((variant) => variant.priceCents === price) ? price : undefined;
}

function describeQuantity(stock: number): StockStatus {
  if (stock === 0) return { label: "Out of stock", attention: true, alert: true };
  if (stock <= 2) return { label: `Low stock · ${stock}`, attention: true };
  return { label: `Supplier reports ${stock} in stock`, attention: false };
}

export function describeBrowserStock(stock: BrowserStock, checkedAt: number, now: number): StockStatus {
  if (now - checkedAt >= STOCK_STALE_MS) return { label: "Stock check expired", attention: true };
  if (stock.state === "out-of-stock") return describeQuantity(0);
  if (stock.state === "unavailable") return { label: "Supplier listing unavailable", attention: true, alert: true };
  if (stock.state === "unknown") return { label: "Could not verify stock", attention: true };
  return stock.quantity === undefined ? { label: "Available to order", attention: false } : describeQuantity(stock.quantity);
}

export function describeStock(id: string | null, result: SupplierResult | undefined, variantId: string, now: number): StockStatus {
  if (!id) return { label: "Needs a direct AliExpress link", attention: true };
  if (!result) return { label: "Not yet checked", attention: true };
  if (now - result.checkedAt >= STOCK_STALE_MS) return { label: "Stock check expired", attention: true };
  if (result.state === "unknown") return { label: "Could not verify stock", attention: true };
  if (result.state === "unavailable") return { label: "Supplier listing unavailable", attention: true, alert: true };
  if (result.variants.length && result.variants.every((item) => item.stock === 0)) return { label: "Out of stock", attention: true, alert: true };
  if (!variantId && result.variants.length > 1 && result.variants.every((item) => item.available || (item.stock ?? 0) > 0))
    return { label: "In stock", attention: false };
  const variant = variantId ? result.variants.find((item) => item.id === variantId) : result.variants.length === 1 ? result.variants[0] : undefined;
  if (!variant) return { label: variantId ? "Saved variant no longer returned" : "Confirm the exact variant", attention: true };
  if (variant.stock === null) return variant.available ? { label: "In stock", attention: false } : { label: "Variant stock not reported", attention: true };
  return describeQuantity(variant.stock);
}
