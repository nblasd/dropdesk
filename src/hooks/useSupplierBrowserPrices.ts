"use client";

import { useEffect, useRef, useState } from "react";
import type { BrowserOffer } from "@/lib/supplier-monitor";
import { parseBrowserStock } from "@/lib/supplier-stock";

// The extension manifest's public key keeps this ID consistent across installs.
const extensionId = "cimddfalkoapgpdkhmadidbfcllachhl";
type PriceMessage = { type: "dropdesk-price-ping" } | { type: "dropdesk-price-read"; url: string };
type ExtensionReply = { ready?: true; stockChecks?: true; cents?: number | null; stock?: unknown; blocked?: true; currencyMismatch?: true; error?: string };
type Runtime = {
  lastError?: { message?: string };
  sendMessage?: (id: string, message: PriceMessage, callback: (reply?: ExtensionReply) => void) => void;
};
type BrowserResults = { pages: Record<string, BrowserOffer>; checkedAt: number };
const EMPTY: BrowserResults = { pages: {}, checkedAt: 0 };

function send(message: PriceMessage, timeout: number): Promise<ExtensionReply | null> {
  const runtime = (window as Window & { chrome?: { runtime?: Runtime } }).chrome?.runtime;
  if (!runtime?.sendMessage) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), timeout);
    try {
      runtime.sendMessage?.(extensionId, message, (reply) => {
        window.clearTimeout(timer);
        resolve(runtime.lastError ? null : reply ?? null);
      });
    } catch {
      window.clearTimeout(timer);
      resolve(null);
    }
  });
}

export function useSupplierBrowserPrices(scope: string) {
  const key = `dropdesk:ali-browser:v1:${scope}`;
  const [extension, setExtension] = useState({ connected: false, stockChecks: false });
  const [state, setState] = useState({ key: "", results: EMPTY, notice: "", busy: false });
  const [now, setNow] = useState(0);
  const current = state.key === key ? state : { key, results: EMPTY, notice: "", busy: false };
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    let mounted = true;
    const detect = async () => {
      const reply = await send({ type: "dropdesk-price-ping" }, 2500);
      if (mounted) setExtension({ connected: reply?.ready === true, stockChecks: reply?.stockChecks === true });
    };
    void detect();
    window.addEventListener("focus", detect);
    return () => {
      mounted = false;
      window.removeEventListener("focus", detect);
    };
  }, []);

  useEffect(() => {
    let results = EMPTY;
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? "null");
      if (typeof stored?.checkedAt === "number" && stored.pages && typeof stored.pages === "object") results = stored;
    } catch { /* Browser storage is optional. */ }
    setState({ key, results, notice: "", busy: false });
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      window.clearInterval(timer);
      active.current?.abort();
      active.current = null;
    };
  }, [key]);

  async function check(urls: string[]) {
    if (!urls.length || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    let results = current.results;
    let verified = 0;
    let stockVerified = 0;
    let currencyMismatches = 0;
    let notice = "";
    try {
      for (const [index, url] of urls.entries()) {
        setState({ key, results, busy: true, notice: `Checking link ${index + 1} of ${urls.length}…` });
        const reply = await send({ type: "dropdesk-price-read", url }, 22_000);
        if (controller.signal.aborted) return;
        if (!reply) throw new Error("DropDesk lost contact with the extension. Reload this page and check again.");
        if (reply.error) throw new Error(reply.error);
        const value = reply.cents;
        const cents = typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 99_999_999 ? value : null;
        const stock = parseBrowserStock(reply.stock);
        if (stock && stock.state !== "unknown") stockVerified += 1;
        if (cents !== null) verified += 1;
        if (reply.currencyMismatch) currencyMismatches += 1;
        const checkedAt = Date.now();
        const observation: BrowserOffer = { cents, checkedAt, source: "Browser price", stock, ...(reply.currencyMismatch ? { currencyMismatch: true } : {}) };
        results = { checkedAt, pages: { ...results.pages, [url]: observation } };
        setNow(checkedAt);
        try { localStorage.setItem(key, JSON.stringify(results)); } catch { /* Browser storage is optional. */ }
        if (reply.blocked) throw new Error("AliExpress asked for verification and paused the check. Open AliExpress in your browser and complete its verification before checking again.");
      }
      notice = `Verified ${verified} of ${urls.length} AliExpress prices.`;
      if (extension.stockChecks) notice += ` Verified stock for ${stockVerified} of ${urls.length} links.`;
      if (currencyMismatches) notice += ` ${currencyMismatches === 1 ? "One link showed" : `${currencyMismatches} links showed`} a different currency. Set AliExpress to USD and check again.`;
    } catch (error) {
      notice = error instanceof Error ? error.message : "The AliExpress check stopped.";
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setState({ key, results, notice, busy: false });
    }
  }

  return { ...extension, check, now, ...current };
}
