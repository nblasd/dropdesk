import assert from "node:assert/strict";
import { test } from "node:test";
import {
  aliExpressProductId, describeStock, parseSupplierResult, STOCK_STALE_MS,
} from "../src/lib/supplier-stock.ts";

const timestamp = Date.UTC(2026, 11, 5);
const direct = "https://www.aliexpress.us/item/3251800924796359.html?spm=tracking";
const product = (skus, country = "US", status = "onSelling") => ({
  aliexpress_ds_product_get_response: { result: {
    ae_item_base_info_dto: {product_status_type: status, product_id: "1000001111111111"},
    product_id_converter_result: {main_product_id: "1000001111111111", sub_product_id: '{"US":"3251800924796359"}'},
    logistics_info_dto: {ship_to_country: country},
    ae_item_sku_info_dtos: {ae_item_sku_info_d_t_o: skus},
  }},
});

test("uses the source item ID and ignores tracking and spoofed hosts", () => {
  assert.equal(aliExpressProductId(direct), "3251800924796359");
  assert.equal(aliExpressProductId("https://aliexpress.com.evil.example/item/3251800924796359.html"), null);
  assert.equal(aliExpressProductId("https://a.aliexpress.com/_foo"), null);
  assert.equal(aliExpressProductId("http://aliexpress.com/item/3251800924796359.html"), null);
});
test("does not confuse in-stock and sold-out variants", () => {
  const parsed = parseSupplierResult(product([
    {id: "blue", sku_available_stock: 10, ae_sku_property_dtos: [{sku_property_value: "Blue"}]},
    {id: "red", sku_available_stock: "0"},
    {id: "green", sku_available_stock: "", sku_stock: true},
  ]), "US", timestamp);
  assert.equal(parsed.variants[0].label, "Blue");
  assert.deepEqual(parsed.variants.map(v => v.stock), [10, 0, null]);
  assert.equal(describeStock("1", parsed, "", timestamp).label, "Confirm the exact variant");
  assert.equal(describeStock("1", parsed, "blue", timestamp).attention, false);
  assert.equal(describeStock("1", parsed, "red", timestamp).label, "Out of stock");
  assert.equal(describeStock("1", parsed, "green", timestamp).label, "Variant stock not reported");
  assert.equal(describeStock("1", parsed, "purple", timestamp).attention, true);
  assert.equal(describeStock("1", parsed, "blue", timestamp + STOCK_STALE_MS).label, "Stock check expired");
});
test("marks missing authorization and mismatched destination as unverified", () => {
  assert.equal(parseSupplierResult({error_response: {code: 27}}, "US", timestamp).state, "unknown");
  assert.equal(parseSupplierResult(product([{id:"blue", sku_available_stock: 20}], "CA"), "US", timestamp).state, "unknown");
  assert.equal(parseSupplierResult(product([], "US", "offline"), "US", timestamp).state, "unavailable");
});

test("requires an exact response ID or documented regional match", () => {
  const payload = product([{id: "blue", sku_available_stock: 20}]);
  assert.equal(parseSupplierResult(payload, "US", timestamp, "3251800924796359").state, "reported");
  assert.equal(parseSupplierResult(payload, "US", timestamp, "9999999999999999").state, "unknown");
});
