"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { canonicalAliExpressUrl, displayUsd, listingPriceStatus, PRICE_STALE_MS, type PagePrice } from "@/lib/supplier-price";

type ListingPriceRow = { source?: unknown; sourceUrl?: unknown; supplierPrice?: unknown; supplierPriceObserved?: unknown; supplierPriceObservedAt?: unknown };
type PriceData = { results: Record<string, PagePrice>; checkedAt: number };
type Props = { clientId?: string; cacheScope?: string; getToken?: () => Promise<string | null> };
const EMPTY: PriceData = { results: {}, checkedAt: 0 };
const PagePricesContext = createContext({ results: EMPTY.results, now: 0 });
const pageChecksEnabled = process.env.NEXT_PUBLIC_ALIEXPRESS_PRICE_PAGE_CHECKS === "true";
const isAliExpress = (row: ListingPriceRow) => !!canonicalAliExpressUrl(row.sourceUrl) || String(row.source ?? "").toLowerCase().replace(/\s/g, "") === "aliexpress";

export function SupplierPriceCell({ row }: { row: ListingPriceRow }) {
  const { results, now } = useContext(PagePricesContext);
  if (!isAliExpress(row)) return <td>—</td>;
  const url = canonicalAliExpressUrl(row.sourceUrl);
  const { baseline, current, source, pageStatus, increase } = listingPriceStatus(row.supplierPrice, row.supplierPriceObserved, url ? results[url] : undefined, now, row.supplierPriceObservedAt);
  return (
    <td className="supplier-price-cell">
      <span>Saved: {baseline === null ? "Not set" : displayUsd(baseline)}</span>
      <span>Latest: {current === null ? "Not verified" : displayUsd(current)}{source ? ` (${source.toLowerCase()})` : ""}</span>
      {increase !== null && <strong className="supplier-price-alert"><AlertTriangle size={14} aria-hidden="true" /> Up {displayUsd(increase)}</strong>}
      {pageStatus && <small>{pageStatus}</small>}
    </td>
  );
}

export function SupplierPrices({ rows, clientId, cacheScope, getToken, children }: Props & { rows: ListingPriceRow[]; children: ReactNode }) {
  const [cache, setCache] = useState<PriceData>(EMPTY);
  const [now, setNow] = useState(0);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const running = useRef(false);
  const lastAttempt = useRef(0);
  const key = cacheScope ? `dropdesk:ali-price:v1:${cacheScope}` : null;
  const hasLinks = rows.some((row) => !!canonicalAliExpressUrl(row.sourceUrl));
  const canCheck = pageChecksEnabled && !!clientId && !!getToken && hasLinks;

  useEffect(() => {
    active.current = true;
    setNow(Date.now());
    if (key && pageChecksEnabled) {
      try {
        const saved = JSON.parse(localStorage.getItem(key) ?? "null");
        if (saved && typeof saved.checkedAt === "number" && saved.results && typeof saved.results === "object") setCache(saved);
      } catch { /* No saved page-price check. */ }
    }
    return () => { active.current = false; };
  }, [key]);

  const check = useCallback(async () => {
    if (!canCheck || !getToken || running.current) return;
    running.current = true;
    lastAttempt.current = Date.now();
    setBusy(true);
    setNotice("");
    try {
      const token = await getToken();
      if (!token) throw new Error("Sign in to check prices from links.");
      const response = await fetch("/api/supplier-price", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ clientId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not verify prices.");
      if (!active.current) return;
      const next = { results: body.results as PriceData["results"], checkedAt: Date.now() };
      setCache(next);
      setNow(next.checkedAt);
      if (key) {
        try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Storage is optional. */ }
      }
      const entries = Object.values(next.results);
      const verified = entries.filter((row) => row.cents !== null).length;
      setNotice(`Verified ${verified} of ${entries.length} page prices. Unverified prices were not used for alerts.`);
    } catch (error) {
      if (active.current) setNotice(error instanceof Error ? error.message : "Could not verify prices.");
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  }, [canCheck, clientId, getToken, key]);

  useEffect(() => {
    if (!canCheck) return;
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (!document.hidden && time - cache.checkedAt >= PRICE_STALE_MS && time - lastAttempt.current >= PRICE_STALE_MS)
        void check();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [cache.checkedAt, canCheck, check]);

  const tracked = rows.filter(isAliExpress);
  const increases = tracked.filter((row) => {
    const url = canonicalAliExpressUrl(row.sourceUrl);
    return listingPriceStatus(row.supplierPrice, row.supplierPriceObserved, url ? cache.results[url] : undefined, now, row.supplierPriceObservedAt).increase !== null;
  }).length;

  return (
    <PagePricesContext.Provider value={{ results: cache.results, now }}>
      {tracked.length > 0 && (
        <section className="supplier-stock-panel" aria-label="AliExpress price alerts">
          <div className="supplier-stock-top">
            <div><h3>AliExpress price alerts</h3>
              <p>Use Edit on a listing to set your saved USD price and log the latest price.</p></div>
            {canCheck && <button className="button secondary" type="button" disabled={busy} onClick={() => void check()}>
              <RefreshCw size={15} /> {busy ? "Checking…" : "Check page prices"}
            </button>}
          </div>
          <strong className={increases ? "supplier-price-alert" : undefined} role="status">
            {increases ? `${increases} ${increases === 1 ? "listing is" : "listings are"} above your saved price` : "No recorded price increases"}
          </strong>
          {notice && <p role="status">{notice}</p>}
          {canCheck && <small>Checks run while Listings is open. Page prices can reflect a default variant or a promotion; verify the actual checkout price.</small>}
        </section>
      )}
      {children}
    </PagePricesContext.Provider>
  );
}
