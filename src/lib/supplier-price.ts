export type PagePrice = { cents: number | null; checkedAt: number; source?: "AliExpress price" | "Browser price"; currencyMismatch?: boolean };
export const PRICE_STALE_MS = 4 * 60 * 60 * 1000;
export const PRICE_BATCH_SIZE = 25;
const supportedHosts = new Set(["www.aliexpress.com", "aliexpress.com", "www.aliexpress.us", "aliexpress.us", "m.aliexpress.com"]);

export function canonicalAliExpressUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  try {
    const url = new URL(input.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port || !supportedHosts.has(url.hostname)) return null;
    const match = url.pathname.match(/^\/item\/(\d{8,18})\.html\/?$/i);
    if (!match) return null;
    const host = url.hostname.endsWith(".us") ? "www.aliexpress.us" : "www.aliexpress.com";
    return `https://${host}/item/${match[1]}.html`;
  } catch { return null; }
}

export function browserAliExpressUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  try {
    const saved = new URL(input.trim());
    if (saved.protocol !== "https:" || saved.port || saved.username || saved.password) return null;
    if (saved.hostname === "a.aliexpress.com" && /^\/_[a-z\d]+\/?$/i.test(saved.pathname))
      return `${saved.origin}${saved.pathname.replace(/\/$/, "")}`;
    const canonical = canonicalAliExpressUrl(saved.href);
    if (!canonical) return null;
    const product = new URL(canonical);
    for (const key of ["sku_id", "skuId"]) {
      const sku = saved.searchParams.get(key);
      if (sku && /^\d{1,24}$/.test(sku)) product.searchParams.set(key, sku);
    }
    return product.href;
  } catch { return null; }
}

export function usdAmountCents(input: unknown): number | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const match = String(input).trim().match(/^(\d{1,6})(?:\.(\d{1,2}))?$/);
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}

const priceText = (text: string): number | null => {
  const decoded = text.replace(/(?:&nbsp;|&#160;|&#xA0;)/gi, " ").replace(/(?:&dollar;|&#36;|&#x24;)/gi, "$").trim();
  const match = decoded.match(/^(?:US\s*\$|USD\s*\$?|\$)\s*(\d{1,6}|\d{1,3}(?:,\d{3}){1,2})(\.\d{2})$/i);
  return match ? usdAmountCents(match[1].replaceAll(",", "") + match[2]) : null;
};

/** Return only unambiguous displayed price. Don't use list prices, ranges, product-level metadata, or scripts. */
export function extractDisplayedAliExpressPrice(html: string, usdStorefront: boolean): number | null {
  const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>|<!--[\s\S]*?-->/gi, "");
  if (/<title[^>]*>[^<]*(?:captcha|security verification|access denied|page not found)/i.test(markup)) return null;
  const prices = new Set<number>();
  let uncertain = false;
  for (const match of markup.matchAll(/<span\b([^<>]*)>([^<>]{1,80})<\/span\s*>/gi)) {
    const classes = match[1].match(/(?:^|\s)class\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (!(classes?.[1] ?? classes?.[2] ?? "").split(/\s+/).some((cls) => cls.startsWith("price-default--current--"))) continue;
    const raw = match[2].trim();
    if (!usdStorefront && !/^(?:USD|US\s*\$)/i.test(raw)) { uncertain = true; continue; }
    const cents = priceText(raw);
    if (cents === null) uncertain = true;
    else prices.add(cents);
  }
  return !uncertain && prices.size === 1 ? [...prices][0] : null;
}

export const displayUsd = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

export function listingPriceStatus(saved: unknown, manual: unknown, page: PagePrice | undefined, now: number, manualAt: unknown = 0) {
  const baseline = usdAmountCents(saved);
  const entered = usdAmountCents(manual);
  const expired = !!page && now - page.checkedAt >= PRICE_STALE_MS;
  const readPage = !!page && !expired && page.cents !== null &&
    (entered === null || typeof manualAt !== "number" || page.checkedAt >= manualAt);
  const current = readPage ? page.cents : entered;
  return {
    baseline, current,
    source: current === null ? null : readPage ? page.source ?? "Page price" : "Manual price",
    pageStatus: expired ? "Live price is stale" : page?.currencyMismatch ? "AliExpress price is in another currency" : page?.cents === null ? "Live price unverified" : null,
    increase: current !== null && baseline !== null && current > baseline ? current - baseline : null,
  };
}
