export type SupplierVariant = { id: string; label: string; stock: number | null };
export type SupplierResult = {
  state: "reported" | "unavailable" | "unknown";
  checkedAt: number;
  variants: SupplierVariant[];
};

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

export function parseSupplierResult(payload: unknown, destination: string, checkedAt: number, requestedId?: string): SupplierResult {
  const unresolved: SupplierResult = { state: "unknown", checkedAt, variants: [] };
  const root = object(payload);
  if (root.error_response) return unresolved;
  const envelope = object(root.aliexpress_ds_product_get_response);
  const result = object(envelope.result);
  const base = object(result.ae_item_base_info_dto);
  if (Object.keys(base).length === 0) return unresolved;
  if (requestedId) {
    const productId = String(base.product_id ?? "");
    const converter = object(result.product_id_converter_result);
    let regionIds = object(converter.sub_product_id);
    if (typeof converter.sub_product_id === "string") {
      try { regionIds = object(JSON.parse(converter.sub_product_id)); } catch { /* Not a usable regional mapping. */ }
    }
    if (productId !== requestedId && !(String(converter.main_product_id ?? "") === productId &&
      String(regionIds[destination] ?? "") === requestedId)) return unresolved;
  }
  const status = string(base.product_status_type).toLowerCase();
  if (["offline", "notonselling", "expired", "deleted"].includes(status)) return { ...unresolved, state: "unavailable" };
  const logistics = object(result.logistics_info_dto);
  if (string(logistics.ship_to_country).toUpperCase() !== destination || status !== "onselling") return unresolved;
  const variants: SupplierVariant[] = [];
  const seen = new Set<string>();
  for (const entry of array(result.ae_item_sku_info_dtos, "ae_item_sku_info_d_t_o")) {
    const sku = object(entry);
    const id = string(sku.id) || string(sku.sku_id) || string(sku.sku_code);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const properties = array(sku.ae_sku_property_dtos, "ae_sku_property_d_t_o").map((value) => {
      const property = object(value);
      return string(property.property_value_definition_name) || string(property.sku_property_value);
    }).filter(Boolean);
    const raw = sku.sku_available_stock;
    const quantity = typeof raw === "number" || (typeof raw === "string" && /^\d+$/.test(raw)) ? Number(raw) : NaN;
    const explicitlyNotInStock = sku.sku_stock === false || sku.sku_stock === "false";
    const stock = explicitlyNotInStock ? 0 : Number.isSafeInteger(quantity) && quantity >= 0 ? quantity : null;
    variants.push({ id, label: properties.join(" / ") || string(sku.sku_code) || id, stock });
  }
  return variants.length ? { state: "reported", checkedAt, variants } : unresolved;
}

export function describeStock(id: string | null, result: SupplierResult | undefined, variantId: string, now: number) {
  if (!id) return { label: "Needs a direct AliExpress link", attention: true };
  if (!result) return { label: "Not yet checked", attention: true };
  if (now - result.checkedAt >= STOCK_STALE_MS) return { label: "Stock check expired", attention: true };
  if (result.state === "unknown") return { label: "Could not verify stock", attention: true };
  if (result.state === "unavailable") return { label: "Supplier reports listing unavailable", attention: true };
  const variant = result.variants.find((item) => item.id === variantId);
  if (!variant) return { label: variantId ? "Saved variant no longer returned" : "Confirm the exact variant", attention: true };
  if (variant.stock === null) return { label: "Variant stock not reported", attention: true };
  if (variant.stock === 0) return { label: "Out of stock", attention: true };
  if (variant.stock <= 2) return { label: `Low stock · ${variant.stock}`, attention: true };
  return { label: `Supplier reports ${variant.stock} in stock`, attention: false };
}
