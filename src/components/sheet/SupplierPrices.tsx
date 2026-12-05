"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import Link from "next/link";
import type { SupplierMonitoring } from "@/hooks/useSupplierMonitoring";
import { isAliExpressListing, supplierListingStatus, type SupplierListing } from "@/lib/supplier-monitor";
import { browserAliExpressUrl, displayUsd } from "@/lib/supplier-price";
import { aliExpressProductId, validDestination } from "@/lib/supplier-stock";

const SupplierContext = createContext<Pick<SupplierMonitoring, "snapshot" | "now">>({
  snapshot: { products: {}, pages: {}, browserPages: {}, checkedAt: 0 }, now: 0,
});

export function SupplierCells({ row, canEdit, onVariantChange }: { row: SupplierListing; canEdit: boolean; onVariantChange: (value: string) => void }) {
  const { snapshot, now } = useContext(SupplierContext);
  if (!isAliExpressListing(row)) return <><td>—</td><td>—</td></>;
  const { price, productId, stock, purchaseLimit, variantId, variants } = supplierListingStatus(row, snapshot, now);
  return (
    <>
      <td className="supplier-price-cell">
        <span>{price.baseline === null ? "Not set" : displayUsd(price.baseline)}</span>
        <small>{price.current === null ? price.pageStatus ?? "Live price pending" : `${price.source} ${displayUsd(price.current)}`}</small>
        {price.increase !== null && <strong className="supplier-price-alert"><AlertTriangle size={14} aria-hidden="true" /> Up {displayUsd(price.increase)}</strong>}
      </td>
      <td className="supplier-stock-cell">
        <span className={stock.alert ? "supplier-price-alert" : undefined}>
          {stock.alert && <AlertTriangle size={14} aria-hidden="true" />}{stock.label}
        </span>
        {purchaseLimit !== undefined && <small>Purchase limit · {purchaseLimit.toLocaleString()} per shopper</small>}
        {!!variants.length && (variants.length > 1 || variantId) && <select aria-label={`AliExpress variant for ${String(row.title || row.id || "listing")}`}
          disabled={!canEdit} value={variants.some((variant) => variant.id === variantId) ? variantId : ""}
          onChange={(event) => onVariantChange(event.target.value ? `${productId}|${event.target.value}` : "")}>
          <option value="">Choose exact variant</option>
          {variants.map((variant) => <option key={variant.id} value={variant.id}>{variant.label}</option>)}
        </select>}
      </td>
    </>
  );
}

function SupplierCheckControls({ monitoring }: { monitoring: SupplierMonitoring }) {
  const [country, setCountry] = useState(monitoring.destination);
  return (
    <form className="supplier-stock-controls" onSubmit={(event) => { event.preventDefault(); monitoring.check(country); }}>
      <label>Ships to <input value={country} maxLength={2} aria-label="Buyer destination country code"
        onChange={(event) => setCountry(event.target.value.toUpperCase())} /></label>
      <button className="button secondary" type="submit" disabled={monitoring.busy || !validDestination(country)}>
        <RefreshCw size={15} aria-hidden="true" /> {monitoring.busy ? "Checking…" : "Check AliExpress"}
      </button>
    </form>
  );
}

export function SupplierPrices({ rows, clientId, signedIn, monitoring, children }: {
  rows: SupplierListing[];
  clientId: string;
  signedIn: boolean;
  monitoring: SupplierMonitoring;
  children: ReactNode;
}) {
  const tracked = rows.some(isAliExpressListing);
  const hasProductLinks = rows.some((row) => aliExpressProductId(row.sourceUrl));
  const hasBrowserLinks = rows.some((row) => browserAliExpressUrl(row.sourceUrl));
  const alertCount = monitoring.alerts.filter((alert) => alert.clientId === clientId).length;
  const { stockError, pageError, snapshot, now } = monitoring;
  return (
    <SupplierContext.Provider value={{ snapshot, now }}>
      {tracked && (
        <section className="supplier-stock-panel" aria-label="AliExpress alerts">
          <div className="supplier-stock-top">
            <div>
              <h3>AliExpress alerts</h3>
              <p role="status" className={alertCount ? "supplier-price-alert" : undefined}>
                {alertCount ? `${alertCount} ${alertCount === 1 ? "listing needs" : "listings need"} attention` : "No active alerts"}
              </p>
            </div>
            {monitoring.browserConnected && hasBrowserLinks && (
              <button className="button secondary" type="button" disabled={monitoring.browserBusy} onClick={monitoring.checkBrowser}>
                <RefreshCw size={15} aria-hidden="true" /> {monitoring.browserBusy ? "Checking…" : "Check AliExpress"}
              </button>
            )}
            {!monitoring.browserConnected && signedIn && hasProductLinks && <SupplierCheckControls key={monitoring.destination} monitoring={monitoring} />}
          </div>
          {!hasProductLinks && !hasBrowserLinks && <small>Add an AliExpress product link to start checks.</small>}
          {monitoring.browserConnected && <small role="status">{monitoring.browserNotice || (hasBrowserLinks
            ? monitoring.browserStockChecks
              ? "Checks the displayed USD price and stock for your workspace’s AliExpress links."
              : "Checks the displayed USD prices for your workspace’s AliExpress links."
            : "Add a direct aliexpress.com or aliexpress.us item link to check it in your browser.")}</small>}
          {hasBrowserLinks && !monitoring.browserStockChecks && <small>
            <Link href="/extension" prefetch={false}>{monitoring.browserConnected ? "Update the Chrome extension" : "Get the Chrome extension"}</Link> for browser price and stock checks.
          </small>}
          {!monitoring.browserConnected && signedIn && hasProductLinks && <div role="status">
            {stockError && <p>{stockError}</p>}
            {pageError && <p>{pageError}</p>}
            {!stockError && !pageError && <small>{snapshot.checkedAt
              ? `Last checked ${new Date(snapshot.checkedAt).toLocaleString()}`
              : monitoring.busy ? "Checking live prices and stock…" : "Waiting for the first live check."}</small>}
          </div>}
        </section>
      )}
      {children}
    </SupplierContext.Provider>
  );
}
