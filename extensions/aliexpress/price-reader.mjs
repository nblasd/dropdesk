// Chrome serializes this function into the product tab's isolated world.
export function readAliExpressPrice() {
  const page = new URL(location.href);
  const visible = (element) => {
    const style = getComputedStyle(element);
    return element.getClientRects().length > 0 && style.visibility === "visible";
  };
  const visibleElements = (prefixes) => [...document.querySelectorAll(prefixes.map((prefix) => `[class*="${prefix}"]`).join(","))]
    .filter((element) => [...element.classList].some((name) => prefixes.some((prefix) => name.startsWith(prefix))) && visible(element));
  const lines = (elements) => elements.flatMap((element) => element.innerText.split(/\n/).map((line) => line.trim().replace(/[.!]+$/, ""))).filter(Boolean);
  const verification = /captcha|security verification|access denied|verify (?:that )?you are human/i;
  const blocked = verification.test(document.title) || page.searchParams.has("x5secdata") ||
    [...document.querySelectorAll('#captcha, #nc_1_wrapper, iframe[src*="captcha"]')].some(visible);
  if (blocked) return { href: page.href, cents: null, blocked: true };

  const quantityLines = lines(visibleElements(["quantity--info--"]));
  const buyButtons = visibleElements(["buy-now--buynow--", "add-to-cart--addtocart--"]);
  const statusLines = [...quantityLines, ...lines(buyButtons), ...lines(visibleElements(["action--wrap--", "action--stickyWrap--", "product-not-found--"])),
    ...lines([...document.querySelectorAll("h1")].filter(visible))];
  const counts = new Set();
  const limits = new Set();
  let available = false;
  for (const line of quantityLines) {
    const count = line.match(/^(?:only\s+)?(\d{1,7}|\d{1,3}(?:,\d{3}){1,2})(\+)?\s*(?:(?:pcs\.?|pieces?|units?|items?)\s+)?(?:available|in stock|left)(?:\s+in stock)?$/i);
    if (count) {
      const quantity = Number(count[1].replaceAll(",", ""));
      if (!count[2]) counts.add(quantity);
      if (quantity > 0) available = true;
    }
    const limit = line.match(/^(?:max\.?|limit(?:ed)?(?: to)?)\s*(\d{1,7})\s*(?:pcs\.?|pieces?|units?|items?)\s*(?:\/\s*|per\s+)(?:shopper|customer|buyer|order)(?:\s+at this price)?$/i);
    if (limit && Number(limit[1]) > 0) limits.add(Number(limit[1]));
  }
  available ||= statusLines.some((line) => /^(?:(?:this (?:item|product|variant) is )?(?:currently )?)in stock$/i.test(line));
  const soldOut = counts.has(0) || statusLines.some((line) => /^(?:sorry[,!]?\s+)?(?:this (?:item|product|variant) is )?(?:currently |temporarily )?(?:sold out|out of stock)(?: for now)?$/i.test(line));
  const unavailable = statusLines.some((line) => /^(?:sorry[,!]?\s+)?this (?:item|product) is no longer available$/i.test(line));
  const canOrder = buyButtons.some((element) => /^(?:add to (?:cart|bag)|buy now)$/i.test(element.innerText.trim()) &&
    !element.matches(":disabled") && element.getAttribute("aria-disabled") !== "true");

  let state = "unknown";
  const conflictingStock = available && (soldOut || unavailable);
  if (!conflictingStock) {
    if (unavailable) state = "unavailable";
    else if (soldOut) state = "out-of-stock";
    else if (available || canOrder) state = "available";
  }
  const stock = { state,
    ...(state === "available" && counts.size === 1 ? { quantity: [...counts][0] } : {}),
    ...(limits.size === 1 ? { purchaseLimit: [...limits][0] } : {}),
  };
  const reading = { href: page.href, stock, ready: document.readyState !== "loading" };

  const candidates = visibleElements(["price-default--current--", "price--currentPriceText--"]);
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
      return { ...reading, cents: null, currencyMismatch: foreignPrefix || foreignCurrency };
    }
    const cents = Number(match[2].replaceAll(",", "")) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
    if (cents <= 0 || cents > 99_999_999) return { ...reading, cents: null };
    prices.add(cents);
  }
  return { ...reading, cents: prices.size === 1 ? [...prices][0] : null };
}
