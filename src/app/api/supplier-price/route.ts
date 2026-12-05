import { createClient } from "@supabase/supabase-js";
import { canonicalAliExpressUrl, extractDisplayedAliExpressPrice, PRICE_BATCH_SIZE, type PagePrice } from "@/lib/supplier-price";

export const runtime = "nodejs";
export const maxDuration = 60;
const json = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const MAX_HTML_BYTES = 4_000_000;

async function checkPage(url: string): Promise<PagePrice> {
  const unknown: PagePrice = { cents: null, checkedAt: Date.now() };
  try {
    const signal = AbortSignal.timeout(6500);
    const init: RequestInit = { cache: "no-store", redirect: "manual", signal, headers: { Accept: "text/html", "Accept-Language": "en-US,en;q=0.9" } };
    let response = await fetch(url, init);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) return unknown;
      const redirect = canonicalAliExpressUrl(new URL(location, url).href);
      if (!redirect || new URL(redirect).pathname !== new URL(url).pathname || redirect === url) return unknown;
      url = redirect;
      response = await fetch(url, init);
    }
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html") || !response.body) {
      await response.body?.cancel();
      return unknown;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let html = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_HTML_BYTES) { await reader.cancel(); return unknown; }
      html += decoder.decode(value, { stream: true });
    }
    html += decoder.decode();
    return { cents: extractDisplayedAliExpressPrice(html, new URL(url).hostname === "www.aliexpress.us"), checkedAt: Date.now() };
  } catch { return unknown; }
}

export async function POST(req: Request) {
  if (process.env.NEXT_PUBLIC_ALIEXPRESS_PRICE_PAGE_CHECKS !== "true")
    return json({ error: "Automatic page checks are off. You can still log a price manually." }, 503);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const token = req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
  if (!url || !anon || !token) return json({ error: "Sign in to check supplier prices." }, 401);

  const supabase = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
  try {
    const { data: auth, error } = await supabase.auth.getUser(token);
    if (error || !auth.user) return json({ error: "Sign in again to check supplier prices." }, 401);
    const body = await req.text();
    const clientId = body.length < 500 ? JSON.parse(body)?.clientId : null;
    if (typeof clientId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clientId))
      return json({ error: "Select a valid DropDesk client." }, 400);
    // Read only rows visible to this account under the existing Supabase policies.
    const { data, error: readError } = await supabase.from("workspace_rows").select("payload").eq("client_id", clientId)
      .eq("sheet", "Listings").is("deleted_at", null).limit(250);
    if (readError || !data) return json({ error: "Could not load saved links for this client." }, 403);
    const unique = [...new Set(data.flatMap(({ payload }) => {
      const link = canonicalAliExpressUrl(payload?.sourceUrl);
      return link ? [link] : [];
    }))];
    if (unique.length > PRICE_BATCH_SIZE) return json({ error: "This check supports up to 25 distinct AliExpress links per client." }, 400);
    const results: Record<string, PagePrice> = {};
    for (let index = 0; index < unique.length; index += 4) {
      await Promise.all(unique.slice(index, index + 4).map(async (link) => { results[link] = await checkPage(link); }));
    }
    return json({ results });
  } catch { return json({ error: "Could not check prices. Try again later." }, 400); }
}
