import { isoDateToShort, todayIso } from "./format";

export type OrderSort = "default" | "date-desc" | "date-asc" | "profit-desc" | "profit-asc";
export type OrderDateRange = { from: string; to: string };

const orderMonthFormat = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" });
const orderMonthNames = Array.from({ length: 12 }, (_, month) =>
  orderMonthFormat.format(new Date(Date.UTC(2000, month))).toLowerCase(),
);

export function orderDateKey(value: unknown): string {
  if (typeof value !== "string") return "";
  const date = value.trim();
  let key = date.match(/^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}.*)?$/)?.[1];
  if (!key) {
    const parts = date.match(/^([a-z]+)\s+(\d{1,2}),?\s+(\d{4})$/i);
    if (!parts) return "";
    const name = parts[1].toLowerCase();
    const month = orderMonthNames.findIndex((label) => name === label || name === label.slice(0, 3));
    if (month < 0) return "";
    key = `${parts[3]}-${String(month + 1).padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
  }
  const parsed = new Date(`${key}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === key ? key : "";
}

// Normalize a picked start/end pair into a valid inclusive ISO date range.
export function normalizeOrderDateRange(from: string, to: string): OrderDateRange | null {
  const start = orderDateKey(from);
  const end = orderDateKey(to);
  if (!start && !end) return null;
  if (!start) return { from: end, to: end };
  if (!end) return { from: start, to: start };
  return start <= end ? { from: start, to: end } : { from: end, to: start };
}

export function orderDateRangeLabel(range: OrderDateRange | null): string {
  if (!range) return "All dates";
  const from = isoDateToShort(range.from);
  const to = isoDateToShort(range.to);
  if (!from && !to) return "All dates";
  if (!from) return `Until ${to}`;
  if (!to || range.from === range.to) return from;
  return `${from} – ${to}`;
}

// Order money math mirrors the operations spreadsheet: order earning defaults to
// the sub total minus fees, but can be overridden with the actual payout amount.
// Net profit is the order earning minus cost of goods.
export const orderEarnings = (order: Record<string, any>) =>
  +((Number(order.sale) || 0) - (Number(order.fee) || 0) - (Number(order.adFees) || 0)).toFixed(2);

export const orderEarningsValue = (order: Record<string, any>) =>
  order.earnings !== undefined && order.earnings !== null && order.earnings !== ""
    ? Number(order.earnings) || 0
    : orderEarnings(order);

// True when the stored earning still matches the auto-calculated amount, so fee
// changes can safely refresh it. A hand-entered earning is left untouched.
export const isOrderEarningsAuto = (order: Record<string, any>) =>
  order.earnings === undefined ||
  order.earnings === null ||
  order.earnings === "" ||
  Math.abs(Number(order.earnings) - orderEarnings(order)) < 0.005;

export const orderNetProfit = (order: Record<string, any>) =>
  +(orderEarningsValue(order) - (Number(order.cost) || 0)).toFixed(2);

export function viewOrders<Row extends { date?: unknown }>(rows: Row[], range: OrderDateRange | null, sort: OrderSort): Row[] {
  if (!range && sort === "default") return rows;
  const dated = rows.map((row) => ({ row, date: orderDateKey(row.date) }));
  const visible = range
    ? dated.filter(({ date }) => Boolean(date) && date >= range.from && date <= range.to)
    : dated;
  if (sort === "profit-desc" || sort === "profit-asc") {
    const direction = sort === "profit-desc" ? -1 : 1;
    visible.sort((a, b) => direction * (orderNetProfit(a.row) - orderNetProfit(b.row)));
  } else if (sort === "date-desc" || sort === "date-asc") {
    const direction = sort === "date-desc" ? -1 : 1;
    visible.sort((a, b) => {
      if (!a.date || !b.date) return Number(!a.date) - Number(!b.date);
      return direction * a.date.localeCompare(b.date);
    });
  }
  return visible.map(({ row }) => row);
}

// Older rows stored columns the order table no longer shows. Drop them, and
// refresh earnings that were still auto-derived so stored profit stays correct.
const retiredOrderKeys = ["postage", "tracking", "discount", "returnFee", "returnTracking", "ebayReturnFee"];

export const normalizeOrderRow = (row: Record<string, any>) => {
  if (!retiredOrderKeys.some((key) => key in row)) return row;
  const next = { ...row };
  retiredOrderKeys.forEach((key) => delete next[key]);
  const legacyAuto = +(orderEarnings(row) - (Number(row.postage) || 0)).toFixed(2);
  const earnings = Math.abs(Number(row.earnings) - legacyAuto) < 0.005 ? orderEarnings(next) : orderEarningsValue(next);
  return { ...next, earnings, profit: +(earnings - (Number(next.cost) || 0)).toFixed(2) };
};

export const orderDraftTemplate = (): Record<string, string> => ({
  date: todayIso(),
  orderId: "",
  item: "",
  quantity: "1",
  sourceId: "",
  subtotal: "",
  transFee: "",
  adFees: "",
  earnings: "",
  cost: "",
});
