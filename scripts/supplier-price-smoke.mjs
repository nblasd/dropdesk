import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalAliExpressUrl, extractDisplayedAliExpressPrice, listingPriceStatus, PRICE_STALE_MS, usdAmountCents } from "../src/lib/supplier-price.ts";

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
