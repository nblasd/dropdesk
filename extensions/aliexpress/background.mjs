import { readAliExpressPrice } from "./price-reader.mjs";

const productHosts = new Set(["www.aliexpress.com", "aliexpress.com", "www.aliexpress.us", "aliexpress.us", "m.aliexpress.com"]);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let activeTab = false;

function productUrl(input, allowShare = false) {
  if (typeof input !== "string" || input.length > 2048) return null;
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    if (allowShare && url.hostname === "a.aliexpress.com" && /^\/_[a-z\d]+\/?$/i.test(url.pathname) && !url.search && !url.hash)
      return { id: null, url };
    if (!productHosts.has(url.hostname)) return null;
    const id = url.pathname.match(/^\/item\/(\d{8,18})\.html\/?$/i)?.[1];
    return id ? { id, url } : null;
  } catch { return null; }
}

function isDropDesk(sender) {
  if (!sender.tab || (sender.frameId != null && sender.frameId !== 0)) return false;
  try {
    const url = new URL(sender.url);
    return url.origin === "https://dropdesk-eta.vercel.app" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname));
  } catch { return false; }
}

function isSameProduct(requested, resolved) {
  if (!requested.id || requested.id === resolved.id) return true;
  const startsInUs = requested.url.hostname.endsWith(".us");
  const endsInUs = resolved.url.hostname.endsWith(".us");
  const adaptation = resolved.url.searchParams.get("gatewayAdapt");
  return startsInUs !== endsInUs && adaptation === (startsInUs ? "usa2glo4itemAdapt" : "glo2usa4itemAdapt");
}

async function checkProduct(product, windowId) {
  let tabId;
  try {
    const tab = await chrome.tabs.create({ url: product.url.href, active: false, windowId });
    tabId = tab.id;
    const deadline = Date.now() + 17_000;
    let lastReading;
    let stableReading;
    let completeSince;
    while (Date.now() < deadline) {
      await delay(500);
      const loaded = await chrome.tabs.get(tabId);
      const resolved = productUrl(loaded.url);
      if (!resolved || !isSameProduct(product, resolved)) {
        lastReading = undefined;
        stableReading = undefined;
        completeSince = undefined;
        if (loaded.status === "complete") break;
        continue;
      }
      const [read] = await chrome.scripting.executeScript({ target: { tabId }, func: readAliExpressPrice, injectImmediately: true });
      const result = read?.result;
      if (!result || productUrl(result.href)?.id !== resolved.id) return { cents: null };
      if (result.blocked) return { cents: null, blocked: true };
      const offer = { cents: result.cents, stock: result.stock, ...(result.currencyMismatch ? { currencyMismatch: true } : {}) };
      const signature = JSON.stringify([resolved.id, offer]);
      if (lastReading?.id !== resolved.id) completeSince = undefined;
      if (loaded.status === "complete") completeSince ??= Date.now();
      else completeSince = undefined;
      const stockConfirmed = result.stock?.state && result.stock.state !== "unknown";
      const priceResolved = result.cents !== null || result.currencyMismatch;
      stableReading = result.ready && lastReading?.signature === signature ? offer : undefined;
      const settled = completeSince && Date.now() - completeSince >= 1250;
      if (stableReading && ((result.stock?.state === "available" && priceResolved) || ((stockConfirmed || priceResolved) && settled))) {
        return stableReading;
      }
      lastReading = { id: resolved.id, signature };
    }
    return stableReading ?? { cents: null };
  } catch {
    return { cents: null };
  } finally {
    if (tabId !== undefined) await chrome.tabs.remove(tabId).catch(() => {});
  }
}

chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
  if (!isDropDesk(sender)) return;
  if (message?.type === "dropdesk-price-ping") {
    respond({ ready: true, stockChecks: true });
    return;
  }
  if (message?.type !== "dropdesk-price-read") return;
  const product = productUrl(message.url, true);
  if (!product || product.url.hash || [...product.url.searchParams].some(([key, value]) =>
    !["skuId", "sku_id"].includes(key) || !/^\d{1,24}$/.test(value))) {
    respond({ error: "Use an AliExpress product or share link." });
    return;
  }
  if (activeTab) {
    respond({ error: "A price check is already open in this browser." });
    return;
  }
  activeTab = true;
  void checkProduct(product, sender.tab.windowId).then((result) => {
    activeTab = false;
    respond(result);
  });
  return true;
});
