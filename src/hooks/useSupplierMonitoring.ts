"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSupplierBrowserPrices } from "@/hooks/useSupplierBrowserPrices";
import { browserAliExpressUrl, canonicalAliExpressUrl, displayUsd, PRICE_STALE_MS, type PagePrice } from "@/lib/supplier-price";
import { isAliExpressListing, supplierListingStatus, type SupplierListing, type SupplierSnapshot } from "@/lib/supplier-monitor";
import { aliExpressProductId, STOCK_BATCH_SIZE, STOCK_STALE_MS, validDestination, type SupplierResult } from "@/lib/supplier-stock";

const EMPTY: SupplierSnapshot = { products: {}, pages: {}, checkedAt: 0 };
const pageChecksEnabled = process.env.NEXT_PUBLIC_ALIEXPRESS_PRICE_PAGE_CHECKS === "true";
const retryMs = 15 * 60 * 1000;

type ClientListings = { id: string; name: string; rows: SupplierListing[] };
type CheckState = { key: string; snapshot: SupplierSnapshot; busy: boolean; stockError: string; pageError: string };
const initialState: CheckState = { key: "", snapshot: EMPTY, busy: false, stockError: "", pageError: "" };

export type SupplierAlert = { id: string; clientId: string; clientName: string; title: string; messages: string[] };

async function postCheck<T>(endpoint: string, token: string, body: object, signal: AbortSignal): Promise<T> {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not check AliExpress.");
  return result;
}

export function useSupplierMonitoring({ scope, clients, getToken }: {
  scope: string | null;
  clients: ClientListings[];
  getToken: () => Promise<string | null>;
}) {
  const [settings, setSettings] = useState({ scope: "", destination: "US" });
  const destination = settings.scope === scope ? settings.destination : "US";
  const [state, setState] = useState(initialState);
  const [serverTime, setNow] = useState(0);
  const active = useRef<AbortController | null>(null);
  const lastAttempt = useRef({ key: "", links: "", at: 0 });
  const key = scope && scope === settings.scope ? `dropdesk:ali-monitor:v1:${scope}:${destination}` : "";
  const current = key && state.key === key ? state : initialState;
  const { snapshot } = current;
  const browser = useSupplierBrowserPrices(scope ?? "demo");
  const now = Math.max(serverTime, browser.now);
  const listingSnapshot = { ...snapshot, browserPages: browser.results.pages, checkedAt: Math.max(snapshot.checkedAt, browser.results.checkedAt) };

  const productIds = new Set<string>();
  const pageClients = new Set<string>();
  const pageUrls = new Set<string>();
  const browserUrls = new Set<string>();
  const listings = clients.flatMap((client) => client.rows.filter(isAliExpressListing).map((row) => {
    const id = aliExpressProductId(row.sourceUrl);
    if (id) productIds.add(id);
    const browserUrl = browserAliExpressUrl(row.sourceUrl);
    if (browserUrl) browserUrls.add(browserUrl);
    const url = pageChecksEnabled && destination === "US" ? canonicalAliExpressUrl(row.sourceUrl) : null;
    if (url) {
      pageClients.add(client.id);
      pageUrls.add(url);
    }
    return { client, row };
  }));
  const idsKey = [...productIds].sort().join(",");
  const clientsKey = [...pageClients].sort().join(",");
  const urlsKey = [...pageUrls].sort().join(",");
  const links = `${idsKey}|${clientsKey}|${urlsKey}`;

  useEffect(() => {
    if (!scope) return;
    let destination = "US";
    try {
      const stored = localStorage.getItem(`dropdesk:ali-destination:${scope}`);
      if (validDestination(stored)) destination = stored;
    } catch { /* Browser storage is optional. */ }
    setSettings({ scope, destination });
  }, [scope]);

  useEffect(() => {
    if (!key) return;
    let snapshot = EMPTY;
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      if (typeof saved?.checkedAt === "number" && saved.products && saved.pages) snapshot = saved;
    } catch { /* Browser storage is optional. */ }
    setState({ ...initialState, key, snapshot });
    setNow(Date.now());
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [key]);

  const refresh = useCallback(async () => {
    if (!key || current.key !== key || !idsKey || active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    lastAttempt.current = { key, links, at: Date.now() };
    setState((previous) => ({ ...previous, busy: true, stockError: "", pageError: "" }));
    const products = { ...snapshot.products };
    const pages = { ...snapshot.pages };
    let stockError = "";
    let pageError = "";
    let checked = false;
    try {
      const token = await getToken();
      if (!token) throw new Error("Sign in to check AliExpress prices and stock.");
      await Promise.all([
        (async () => {
          try {
            const ids = idsKey.split(",");
            for (let start = 0; start < ids.length; start += STOCK_BATCH_SIZE) {
              const { results } = await postCheck<{ results: Record<string, SupplierResult> }>("/api/supplier-stock", token, {
                ids: ids.slice(start, start + STOCK_BATCH_SIZE), destination,
              }, signal);
              Object.assign(products, results);
              checked = true;
            }
            if (ids.every((id) => products[id]?.state === "unknown")) stockError = "AliExpress could not verify these links. Check your API connection and access token.";
          } catch (error) {
            stockError = error instanceof Error ? error.message : "Could not check AliExpress prices and stock.";
          }
        })(),
        (async () => {
          if (!clientsKey) return;
          try {
            for (const clientId of clientsKey.split(",")) {
              let after: string | undefined;
              do {
                const response = await postCheck<{ results: Record<string, PagePrice>; next?: string }>("/api/supplier-price", token, { clientId, after }, signal);
                Object.assign(pages, response.results);
                checked = true;
                after = response.next;
              } while (after);
            }
          } catch (error) {
            pageError = error instanceof Error ? error.message : "Could not check AliExpress storefront prices.";
          }
        })(),
      ]);
    } catch (error) {
      stockError = error instanceof Error ? error.message : "Could not check AliExpress prices and stock.";
    } finally {
      if (active.current === controller) active.current = null;
      if (!signal.aborted) {
        const time = Date.now();
        const next = { products, pages, checkedAt: checked ? time : snapshot.checkedAt };
        setState({ key, snapshot: next, busy: false, stockError, pageError });
        setNow(time);
        if (checked) {
          try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Browser storage is optional. */ }
        }
      }
    }
  }, [clientsKey, current.key, destination, getToken, idsKey, key, links, snapshot]);

  useEffect(() => {
    if (!idsKey || !key || current.key !== key) return;
    const update = () => {
      const time = Date.now();
      setNow(time);
      const last = lastAttempt.current;
      if (document.hidden || (last.key === key && last.links === links && time - last.at < retryMs)) return;
      const staleStock = idsKey.split(",").some((id) => {
        const entry = snapshot.products[id];
        return !entry || entry.state === "unknown" || time - entry.checkedAt >= STOCK_STALE_MS;
      });
      const stalePrice = urlsKey && urlsKey.split(",").some((url) => {
        const entry = snapshot.pages[url];
        return !entry || time - entry.checkedAt >= PRICE_STALE_MS;
      });
      if (staleStock || stalePrice) void refresh();
    };
    const initial = window.setTimeout(update, 1200);
    const timer = window.setInterval(update, 60_000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, [current.key, idsKey, key, links, refresh, snapshot, urlsKey]);

  const check = (nextDestination: string) => {
    if (!scope || !validDestination(nextDestination)) return;
    if (destination === nextDestination) return void refresh();
    setSettings({ scope, destination: nextDestination });
    try { localStorage.setItem(`dropdesk:ali-destination:${scope}`, nextDestination); } catch { /* Browser storage is optional. */ }
  };

  const alerts: SupplierAlert[] = listings.flatMap(({ client, row }) => {
    const { price, stock } = supplierListingStatus(row, listingSnapshot, now);
    const messages = [];
    if (price.increase !== null) messages.push(`${price.source === "Manual price" ? "Logged price" : "AliExpress price"} is ${displayUsd(price.increase)} above source price`);
    if (stock.alert) messages.push(stock.label);
    return messages.length ? [{
      id: `${client.id}:${String(row.__rowId ?? row.id)}`,
      clientId: client.id,
      clientName: client.name,
      title: String(row.title || row.id || "Listing"),
      messages,
    }] : [];
  });

  return {
    snapshot: listingSnapshot, now, destination, check, alerts, busy: current.busy, stockError: current.stockError, pageError: current.pageError,
    browserConnected: browser.connected, browserStockChecks: browser.stockChecks, browserBusy: browser.busy, browserNotice: browser.notice,
    checkBrowser: () => void browser.check([...browserUrls]),
  };
}

export type SupplierMonitoring = ReturnType<typeof useSupplierMonitoring>;
