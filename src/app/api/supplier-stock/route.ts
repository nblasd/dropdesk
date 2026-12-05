import { createHmac } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import {
  parseSupplierResult, STOCK_BATCH_SIZE, validDestination, validProductId, type SupplierResult,
} from "@/lib/supplier-stock";

export const runtime = "nodejs";
export const maxDuration = 60;
const json = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const ENDPOINT = "https://eco.taobao.com/router/rest";

function platformTimestamp() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace("T", " ");
}

async function checkProduct(id: string, destination: string, credentials: { key: string; secret: string; token: string }): Promise<SupplierResult> {
  const unknown: SupplierResult = { state: "unknown", checkedAt: Date.now(), variants: [] };
  const params: Record<string, string> = {
    app_key: credentials.key, session: credentials.token, method: "aliexpress.ds.product.get",
    sign_method: "hmac", timestamp: platformTimestamp(), format: "json", v: "2.0",
    product_id: id, ship_to_country: destination, target_language: "EN",
    ...(destination === "US" ? { target_currency: "USD" } : {}),
  };
  const unsigned = Object.keys(params).sort().map((key) => key + params[key]).join("");
  params.sign = createHmac("md5", credentials.secret).update(unsigned).digest("hex").toUpperCase();
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST", body: new URLSearchParams(params), cache: "no-store", redirect: "error", signal: AbortSignal.timeout(7500),
    });
    if (!response.ok) return unknown;
    return parseSupplierResult(await response.json(), destination, Date.now(), id);
  } catch {
    return unknown;
  }
}

export async function POST(request: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const auth = request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!auth || !url || !anon) return json({ error: "Sign in to use live stock checks." }, 401);
  const supabase = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  let userId: string | undefined;
  try {
    const { data, error } = await supabase.auth.getUser(auth);
    if (!error) userId = data.user?.id;
  } catch {
    return json({ error: "Could not verify your sign-in. Try again." }, 503);
  }
  if (!userId) return json({ error: "Sign in again to check stock." }, 401);

  const allowed = (process.env.ALIEXPRESS_STOCK_USER_IDS ?? "").split(",").map((value) => value.trim());
  const key = process.env.ALIEXPRESS_APP_KEY;
  const secret = process.env.ALIEXPRESS_APP_SECRET;
  const token = process.env.ALIEXPRESS_ACCESS_TOKEN;
  if (!key || !secret || !token || !allowed.some(Boolean))
    return json({ error: "Live checks need an authorized AliExpress API connection." }, 503);
  if (!allowed.includes(userId)) return json({ error: "Live stock checks are not enabled for this account." }, 403);

  let body: { ids?: unknown; destination?: unknown };
  try {
    const raw = await request.text();
    if (raw.length > 2000) return json({ error: "The stock-check batch is too large." }, 413);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    body = parsed;
  } catch {
    return json({ error: "Invalid stock-check request." }, 400);
  }
  const { ids, destination } = body;
  if (!validDestination(destination) || !Array.isArray(ids) || !ids.length || ids.length > STOCK_BATCH_SIZE || !ids.every(validProductId))
    return json({ error: "Send valid product IDs and a two-letter buyer destination." }, 400);

  const unique = [...new Set<string>(ids)];
  const results: Record<string, SupplierResult> = {};
  for (let start = 0; start < unique.length; start += 5) {
    await Promise.all(unique.slice(start, start + 5).map(async (id) => {
      results[id] = await checkProduct(id, destination, { key, secret, token });
    }));
  }
  return json({ results });
}
