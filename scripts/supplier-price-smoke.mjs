import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { browserAliExpressUrl, canonicalAliExpressUrl, extractDisplayedAliExpressPrice, listingPriceStatus, PRICE_STALE_MS, usdAmountCents } from "../src/lib/supplier-price.ts";
import { supplierListingStatus } from "../src/lib/supplier-monitor.ts";
import { readAliExpressPrice } from "../extensions/aliexpress/price-reader.mjs";

const sample = '<div class="price-default--currentWrap--A_MNgCG"><span class="price-default--current--F8OlYIo" style="color: rgb(235, 40, 31);" data-spm-anchor-id="a2g0o.detail.0.i1.example">$1.99</span></div>';
const span = (value) => `<span class="price-default--current--fixture">${value}</span>`;

test("recognizes the supplied selector, ignores list prices and tolerates class hash changes", () => {
  assert.equal(extractDisplayedAliExpressPrice(sample, true), 199);
  assert.equal(extractDisplayedAliExpressPrice(sample + '<span class="price-default--original--hash">$9.99</span>', true), 199);
  assert.equal(extractDisplayedAliExpressPrice(span("US $1,200.00"), false), 120000);
});
test("unverified pages, different currencies and ambiguous prices cannot raise false alerts", () => {
  assert.equal(extractDisplayedAliExpressPrice(sample, false), null);
  assert.equal(extractDisplayedAliExpressPrice(sample + span("$2.49"), true), null);
  assert.equal(extractDisplayedAliExpressPrice(span("$1.99 – $2.49"), true), null);
  assert.equal(extractDisplayedAliExpressPrice(span("CA$1.99"), true), null);
  assert.equal(extractDisplayedAliExpressPrice('<title>Security verification</title>' + sample, true), null);
  assert.equal(extractDisplayedAliExpressPrice('<script>const markup = `' + sample + '`;</script>', true), null);
});
test("normalizes only direct AliExpress URLs and discards tracking", () => {
  assert.equal(canonicalAliExpressUrl("https://www.aliexpress.us/item/123456789012.html?utm=something"), "https://www.aliexpress.us/item/123456789012.html");
  assert.equal(canonicalAliExpressUrl("https://www.aliexpress.us.other.com/item/123456789012.html"), null);
  assert.equal(canonicalAliExpressUrl("https://secure.aliexpress.com/item/123456789012.html"), null);
  assert.equal(canonicalAliExpressUrl("https://user@www.aliexpress.us/item/123456789012.html"), null);
});
test("only flags increases above the saved price and honors missing, stale or newer manual values", () => {
  assert.equal(usdAmountCents("1.99"), 199);
  assert.equal(usdAmountCents("1.999"), null);
  assert.equal(listingPriceStatus("1.99", "2.49", undefined, 100).increase, 50);
  assert.equal(listingPriceStatus("1.99", "1.99", undefined, 100).increase, null);
  assert.equal(listingPriceStatus("", "2.49", undefined, 100).increase, null);
  assert.equal(listingPriceStatus("1.99", "", {cents: 249, checkedAt:100}, 100 + PRICE_STALE_MS).current, null);
  assert.equal(listingPriceStatus("1.99", "", {cents: null, checkedAt:100}, 101).current, null);
  assert.equal(listingPriceStatus("1.99", "2.29", {cents:249, checkedAt:100}, 102, 101).current, 229);
});

test("browser check links keep SKU choices and supported share paths without tracking", () => {
  assert.equal(browserAliExpressUrl("https://www.aliexpress.com/item/123456789012.html?sku_id=998877&tracking=1#fragment"), "https://www.aliexpress.com/item/123456789012.html?sku_id=998877");
  assert.equal(browserAliExpressUrl("https://a.aliexpress.com/_Demo123?tracking=1"), "https://a.aliexpress.com/_Demo123");
  assert.equal(browserAliExpressUrl("https://a.aliexpress.com.evil.example/_Demo123"), null);
});

function readBrowserPage(elements, { title = "AliExpress product", host = "www.aliexpress.com", currency } = {}) {
  return runInNewContext(`(${readAliExpressPrice})()`, {
    URL,
    location: { href: `https://${host}/item/123456789012.html` },
    getComputedStyle: () => ({ visibility: "visible" }),
    document: {
      title,
      readyState: "complete",
      querySelectorAll: (selector) => {
        if (selector.startsWith("meta")) return currency ? [{ getAttribute: () => currency }] : [];
        const classes = [...selector.matchAll(/\[class\*="([^"]+)"\]/g)].map((match) => match[1]);
        return elements.filter(([className]) => classes.some((prefix) => className.includes(prefix)))
          .map(([className, innerText, { hidden = false, disabled = false } = {}]) => ({
            innerText, classList: [className], getClientRects: () => hidden ? [] : [{}],
            matches: (selector) => selector === ":disabled" && disabled,
            getAttribute: () => null,
          }));
      },
    },
  });
}

test("browser reader uses visible USD product prices and rejects challenges and ambiguous values", () => {
  const read = (values, options) => readBrowserPage(values.map(([value, hidden]) => ["price-default--current--test", value, { hidden }]), options);
  assert.equal(read([["US $3.50"], ["US $6.00", true]]).cents, 350);
  assert.equal(read([["$3.50"]], { currency: "USD" }).cents, 350);
  assert.equal(read([["$3.50"]], { host: "www.aliexpress.us", currency: "CAD" }).cents, null);
  assert.equal(read([["Rs.320"]]).currencyMismatch, true);
  assert.equal(read([["$3.50"]]).cents, null);
  assert.equal(read([["US $3.50 – US $6.00"]]).cents, null);
  assert.equal(read([["US $3.50"], ["US $6.00"]]).cents, null);
  assert.equal(read([["US $3.50"]], { title: "Security verification" }).blocked, true);
});

test("browser stock reads the quantity panel and keeps shopper limits separate", () => {
  const quantity = "quantity--info--jnoo_pD";
  const cap = "Max. 1 pcs/shopper at this price";
  const buy = "buy-now--buynow--OH44OI8";
  const price = ["price-default--current--test", "Rs.320"];
  assert.deepEqual({ ...readBrowserPage([[quantity, cap]]).stock }, { state: "unknown", purchaseLimit: 1 });
  assert.deepEqual({ ...readBrowserPage([[quantity, cap], [buy, "Buy now"]]).stock }, { state: "available", purchaseLimit: 1 });
  assert.equal(readBrowserPage([[quantity, cap], [buy, "Buy now", { disabled: true }]]).stock.state, "unknown");
  assert.deepEqual({ ...readBrowserPage([[quantity, `Only 2 left\n${cap}`], price]).stock }, { state: "available", quantity: 2, purchaseLimit: 1 });
  assert.deepEqual({ ...readBrowserPage([[quantity, "100+ pieces available"]]).stock }, { state: "available" });
  assert.deepEqual({ ...readBrowserPage([[quantity, "5,012 pieces available"], [quantity, "Sold out", { hidden: true }]]).stock }, { state: "available", quantity: 5012 });
  assert.equal(readBrowserPage([["action--wrap--test", "This item is currently out of stock"], price]).stock.state, "out-of-stock");
  assert.equal(readBrowserPage([[quantity, "0 pieces available"]]).stock.state, "out-of-stock");
  assert.equal(readBrowserPage([[quantity, "Only 2 left"], ["action--wrap--test", "Sold out"]]).stock.state, "unknown");
  assert.equal(readBrowserPage([["product-not-found--test", "Sorry, this product is no longer available."]]).stock.state, "unavailable");
  assert.equal(readBrowserPage([[quantity, "Sold out"]], { title: "Security verification" }).stock, undefined);
});

test("browser observations drive the listing alert for the exact checked URL", () => {
  const sourceUrl = "https://www.aliexpress.com/item/123456789012.html?skuId=111";
  const snapshot = { products: {}, pages: {}, browserPages: { [sourceUrl]: { cents: 450, checkedAt: 100, source: "Browser price" } }, checkedAt: 100 };
  const listing = { sourceUrl, supplierPrice: "3.00" };
  assert.equal(supplierListingStatus(listing, snapshot, 101).price.increase, 150);
  assert.equal(supplierListingStatus({ ...listing, sourceUrl: sourceUrl.replace("111", "222") }, snapshot, 101).price.increase, null);
  assert.equal(supplierListingStatus(listing, snapshot, 100 + PRICE_STALE_MS).price.current, null);
});

test("browser stock drives only fresh, matching availability alerts even without a USD price", () => {
  const sourceUrl = "https://www.aliexpress.com/item/123456789012.html?skuId=111";
  const browserPages = { [sourceUrl]: { cents: null, checkedAt: 100, stock: { state: "out-of-stock", purchaseLimit: 1 } } };
  const snapshot = { products: {}, pages: {}, browserPages, checkedAt: 100 };
  const listing = { sourceUrl, supplierPrice: "3.00" };
  const match = supplierListingStatus(listing, snapshot, 101);
  assert.equal(match.stock.label, "Out of stock");
  assert.equal(match.stock.alert, true);
  assert.equal(match.purchaseLimit, 1);
  assert.equal(match.price.increase, null);
  assert.equal(supplierListingStatus({ ...listing, sourceUrl: sourceUrl.replace("111", "222") }, snapshot, 101).stock.alert, undefined);
  assert.equal(supplierListingStatus({ ...listing, aliExpressVariant: "123456789012|red" }, snapshot, 101).stock.alert, undefined);
  assert.equal(supplierListingStatus(listing, snapshot, 100 + PRICE_STALE_MS).stock.alert, undefined);
  browserPages[sourceUrl].stock = { state: "unknown", purchaseLimit: 1 };
  const limitOnly = supplierListingStatus(listing, snapshot, 101);
  assert.equal(limitOnly.stock.label, "Could not verify stock");
  assert.equal(limitOnly.stock.alert, undefined);
  assert.equal(limitOnly.purchaseLimit, 1);
});
