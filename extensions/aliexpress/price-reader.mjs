// Chrome serializes this function into the product tab's isolated world.
export function readAliExpressPrice() {
  const page = new URL(location.href);
  const visible = (element) => {
    const style = getComputedStyle(element);
    return element.getClientRects().length > 0 && style.visibility === "visible";
  };
  const verification = /captcha|security verification|access denied|verify (?:that )?you are human/i;
  const blocked = verification.test(document.title) || page.searchParams.has("x5secdata") ||
    [...document.querySelectorAll('#captcha, #nc_1_wrapper, iframe[src*="captcha"]')].some(visible);
  if (blocked) return { href: page.href, cents: null, blocked: true };

  const pricePrefixes = ["price-default--current--", "price--currentPriceText--"];
  const candidates = [...document.querySelectorAll(pricePrefixes.map((prefix) => `[class*="${prefix}"]`).join(","))]
    .filter((element) => [...element.classList].some((name) => pricePrefixes.some((prefix) => name.startsWith(prefix))) && visible(element));
  const currencies = new Set([...document.querySelectorAll('meta[itemprop="priceCurrency"], meta[property="product:price:currency"], meta[property="og:price:currency"]')]
    .map((element) => element.getAttribute("content")?.trim().toUpperCase()).filter(Boolean));
  const usdStorefront = currencies.size ? currencies.size === 1 && currencies.has("USD") : page.hostname.endsWith(".us");
  const prices = new Set();
  for (const element of candidates) {
    const value = element.innerText.trim();
    if (!value) continue;
    const match = value.match(/^(US\s*\$|USD\s*\$?|\$)\s*(\d{1,6}|\d{1,3}(?:,\d{3}){1,2})(?:\.(\d{1,2}))?$/i);
    if (!match || (match[1] === "$" && !usdStorefront)) {
      const foreignPrefix = !match && /^(?:Rs\.?|[A-Z]{3}\b|[A-Z]{1,3}\$|[€£¥₹₨])\s*\d/i.test(value);
      const foreignCurrency = currencies.size === 1 && !currencies.has("USD");
      return { href: page.href, cents: null, currencyMismatch: foreignPrefix || foreignCurrency };
    }
    const cents = Number(match[2].replaceAll(",", "")) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
    if (cents <= 0 || cents > 99_999_999) return { href: page.href, cents: null };
    prices.add(cents);
  }
  return { href: page.href, cents: prices.size === 1 ? [...prices][0] : null };
}
