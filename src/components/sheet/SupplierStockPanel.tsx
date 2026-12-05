"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  aliExpressProductId, describeStock, STOCK_BATCH_SIZE, STOCK_STALE_MS, validDestination, type SupplierResult,
} from "@/lib/supplier-stock";

type ListingRow = { id?: unknown; __rowId?: unknown; title?: unknown; source?: unknown; sourceUrl?: unknown; aliExpressVariant?: unknown };
type Snapshot = { results: Record<string, SupplierResult>; updatedAt: number };
const EMPTY: Snapshot = { results: {}, updatedAt: 0 };

export function SupplierStockPanel({
  rows, cacheScope, canEdit, getToken, onVariantChange,
}: {
  rows: ListingRow[];
  cacheScope: string;
  canEdit: boolean;
  getToken: () => Promise<string | null>;
  onVariantChange: (row: ListingRow, variant: string) => void;
}) {
  const [destination, setDestination] = useState("US");
  const [cache, setCache] = useState<{ key: string; snapshot: Snapshot }>({ key: "", snapshot: EMPTY });
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const inFlight = useRef(false);
  const lastAttempt = useRef(0);
  const activeKey = useRef("");
  const key = `dropdesk:stock:v1:${cacheScope}:${destination}`;
  const snapshot = cache.key === key ? cache.snapshot : EMPTY;
  const supplies = useMemo(() => rows.flatMap((row) => {
    const id = aliExpressProductId(row.sourceUrl);
    return id || String(row.source ?? "").toLowerCase().replace(/\s/g, "") === "aliexpress" ? [{ row, id }] : [];
  }), [rows]);
  const ids = useMemo(() => [...new Set(supplies.flatMap(({ id }) => id ? [id] : []))], [supplies]);

  useEffect(() => {
    activeKey.current = key;
    let snapshot = EMPTY;
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      if (saved && typeof saved.updatedAt === "number" && saved.results && typeof saved.results === "object")
        snapshot = saved;
    } catch { /* Storage is optional. */ }
    setCache({ key, snapshot });
    setNotice("");
    return () => { if (activeKey.current === key) activeKey.current = ""; };
  }, [key]);

  const refresh = useCallback(async () => {
    if (inFlight.current || !validDestination(destination) || !ids.length) return;
    inFlight.current = true;
    lastAttempt.current = Date.now();
    setBusy(true);
    setNotice("");
    const results: Snapshot["results"] = {};
    try {
      const token = await getToken();
      if (!token) throw new Error("Sign in to check live AliExpress stock. The demo does not contact suppliers.");
      for (let start = 0; start < ids.length; start += STOCK_BATCH_SIZE) {
        if (activeKey.current !== key) return;
        const response = await fetch("/api/supplier-stock", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ ids: ids.slice(start, start + STOCK_BATCH_SIZE), destination }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Live stock check failed. Try again.");
        Object.assign(results, data.results);
      }
      if (activeKey.current !== key) return;
      const next = { results, updatedAt: Date.now() };
      setCache({ key, snapshot: next });
      setNow(next.updatedAt);
      try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* No storage required for this visit. */ }
      const unknown = Object.values(results).filter((entry) => entry.state === "unknown").length;
      setNotice(unknown === ids.length ? "AliExpress did not confirm availability for any of these items. Check API authorization or verify the links." :
        `Checked ${ids.length} AliExpress ${ids.length === 1 ? "product" : "products"} for ${destination}.`);
    } catch (err) {
      if (activeKey.current === key) setNotice(err instanceof Error ? err.message : "Could not check AliExpress stock.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [destination, getToken, ids, key]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (!document.hidden && snapshot.updatedAt && time - snapshot.updatedAt >= STOCK_STALE_MS && time - lastAttempt.current >= 15 * 60 * 1000)
        void refresh();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [refresh, snapshot.updatedAt]);

  if (!supplies.length) return null;
  const summaries = supplies.map(({ row, id }) => {
    const result = id ? snapshot.results[id] : undefined;
    const mapping = String(row.aliExpressVariant ?? "");
    const variantId = id && mapping.startsWith(`${id}|`) ? mapping.slice(id.length + 1) : "";
    return { row, id, result, variantId, status: describeStock(id, result, variantId, now) };
  });
  const needsAttention = summaries.filter(({ status }) => status.attention);
  const visible = showAll ? summaries : needsAttention;

  return (
    <section className="supplier-stock-panel" aria-label="AliExpress supplier stock">
      <div className="supplier-stock-top">
        <div>
          <h3>AliExpress stock checks</h3>
          <p>Check your listings together. Dropdesk does not change eBay quantities.</p>
        </div>
        <div className="supplier-stock-controls">
          <label>Ships to <input value={destination} maxLength={2} aria-label="Buyer destination country code"
            onChange={(event) => setDestination(event.target.value.toUpperCase())} /></label>
          <button className="button secondary" type="button" disabled={busy || !ids.length || !validDestination(destination)} onClick={() => void refresh()}>
            <RefreshCw size={15} /> {busy ? "Checking…" : "Check AliExpress"}
          </button>
        </div>
      </div>
      <div className="supplier-stock-top">
        <span role="status">{notice || (snapshot.updatedAt ? `Last checked: ${new Date(snapshot.updatedAt).toLocaleString()}` : "No stock results yet.")}</span>
        <label className="supplier-stock-toggle"><input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.target.checked)} /> Show all</label>
      </div>
      <strong>{needsAttention.length} need attention</strong>
      {visible.length > 0 && <ul>
        {visible.map(({ row, id, result, variantId, status }) => (
          <li key={String(row.__rowId ?? row.id)}>
            <div><b>{String(row.title || row.id || "Listing")}</b><span>{status.label}</span></div>
            {id && !!result?.variants.length && <select aria-label={`AliExpress variant for ${String(row.title || row.id || "listing")}`}
              disabled={!canEdit} value={result.variants.some((variant) => variant.id === variantId) ? variantId : ""}
              onChange={(event) => onVariantChange(row, event.target.value ? `${id}|${event.target.value}` : "")}>
              <option value="">Choose exact variant</option>
              {result.variants.map((variant) => <option key={variant.id} value={variant.id}>{variant.label === variant.id ? variant.label : `${variant.label} · ${variant.id}`}</option>)}
            </select>}
          </li>
        ))}
      </ul>}
      <small>Use the buyer’s country code, such as US. Results reflect supplier-reported stock, not guaranteed delivery. After a successful check, Dropdesk refreshes stale data while this tab is open.</small>
    </section>
  );
}
