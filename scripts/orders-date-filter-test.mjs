import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const workDir = await mkdtemp(join(tmpdir(), "dropdesk-orders-test-"));
try {
  for (const name of ["format", "orders"]) {
    const source = await readFile(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8");
    const output = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
    }).outputText;
    await writeFile(join(workDir, `${name}.js`), output);
  }

  const require = createRequire(import.meta.url);
  const {
    orderDateKey,
    normalizeOrderDateRange,
    orderDateRangeLabel,
    viewOrders,
  } = require(join(workDir, "orders.js"));

  let passed = 0;
  const test = (name, fn) => {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  };

  const rows = [
    { id: "before", date: "2026-10-31", earnings: 100, cost: 0 },
    { id: "start", date: "2026-11-05", earnings: 40, cost: 10 },
    { id: "middle", date: "2026-11-20", earnings: 10, cost: 30 },
    { id: "named", date: "November 23, 2026", earnings: 50, cost: 5 },
    { id: "timestamp", date: "2026-11-30T18:45:00.000Z", earnings: 25, cost: 0 },
    { id: "after", date: "2026-12-01", earnings: 999, cost: 0 },
    { id: "invalid", date: "2026-02-30", earnings: 500, cost: 0 },
    { id: "missing" },
    { id: "empty", date: "" },
  ];

  console.log("orderDateKey");
  test("parses ISO dates, datetimes and long/short month names", () => {
    assert.equal(orderDateKey("2026-11-05"), "2026-11-05");
    assert.equal(orderDateKey("2026-11-30T18:45:00.000Z"), "2026-11-30");
    assert.equal(orderDateKey("November 5, 2026"), "2026-11-05");
    assert.equal(orderDateKey("Nov 5, 2026"), "2026-11-05");
  });
  test("rejects impossible, non-string and malformed dates", () => {
    assert.equal(orderDateKey("2026-02-30"), "");
    assert.equal(orderDateKey("2026-13-01"), "");
    assert.equal(orderDateKey("not a date"), "");
    assert.equal(orderDateKey(""), "");
    assert.equal(orderDateKey(null), "");
    assert.equal(orderDateKey(20261105), "");
  });

  console.log("normalizeOrderDateRange");
  test("keeps a valid ordered range", () => {
    assert.deepEqual(normalizeOrderDateRange("2026-11-05", "2026-11-20"), { from: "2026-11-05", to: "2026-11-20" });
  });
  test("swaps a reversed range", () => {
    assert.deepEqual(normalizeOrderDateRange("2026-11-20", "2026-11-05"), { from: "2026-11-05", to: "2026-11-20" });
  });
  test("keeps a same-day range", () => {
    assert.deepEqual(normalizeOrderDateRange("2026-11-05", "2026-11-05"), { from: "2026-11-05", to: "2026-11-05" });
  });
  test("collapses a single valid endpoint and drops invalid input", () => {
    assert.deepEqual(normalizeOrderDateRange("2026-11-05", ""), { from: "2026-11-05", to: "2026-11-05" });
    assert.deepEqual(normalizeOrderDateRange("", "2026-11-05"), { from: "2026-11-05", to: "2026-11-05" });
    assert.equal(normalizeOrderDateRange("nope", "2026-02-30"), null);
  });

  console.log("orderDateRangeLabel");
  test("labels empty, single-day and multi-day ranges", () => {
    assert.equal(orderDateRangeLabel(null), "All dates");
    assert.equal(orderDateRangeLabel({ from: "2026-11-05", to: "2026-11-05" }), "Nov 05, 2026");
    assert.equal(orderDateRangeLabel({ from: "2026-11-05", to: "2026-12-27" }), "Nov 05, 2026 – Dec 27, 2026");
  });

  console.log("viewOrders");
  test("returns all rows untouched for no range and default sort", () => {
    assert.equal(viewOrders(rows, null, "default"), rows);
  });
  test("filters inclusive boundaries and ignores undated rows", () => {
    const result = viewOrders(rows, { from: "2026-11-05", to: "2026-11-30" }, "default");
    assert.deepEqual(result.map((row) => row.id), ["start", "middle", "named", "timestamp"]);
  });
  test("filters a single day including timestamps and named dates", () => {
    assert.deepEqual(
      viewOrders(rows, { from: "2026-11-23", to: "2026-11-23" }, "default").map((row) => row.id),
      ["named"],
    );
  });
  test("handles leap-day ranges", () => {
    const leapRows = [
      { id: "leap", date: "2024-02-29" },
      { id: "feb28", date: "2024-02-28" },
      { id: "mar01", date: "2024-03-01" },
    ];
    assert.deepEqual(
      viewOrders(leapRows, { from: "2024-02-29", to: "2024-02-29" }, "default").map((row) => row.id),
      ["leap"],
    );
  });
  test("returns an empty list when nothing is in range", () => {
    assert.deepEqual(viewOrders(rows, { from: "2020-01-01", to: "2020-12-31" }, "default"), []);
  });
  test("sorts filtered rows by date and profit in both directions", () => {
    const range = { from: "2026-11-05", to: "2026-11-30" };
    assert.deepEqual(viewOrders(rows, range, "date-desc").map((row) => row.id), ["timestamp", "named", "middle", "start"]);
    assert.deepEqual(viewOrders(rows, range, "date-asc").map((row) => row.id), ["start", "middle", "named", "timestamp"]);
    assert.deepEqual(viewOrders(rows, range, "profit-desc").map((row) => row.id), ["named", "start", "timestamp", "middle"]);
    assert.deepEqual(viewOrders(rows, range, "profit-asc").map((row) => row.id), ["middle", "timestamp", "start", "named"]);
  });
  test("range also applies when sorting without changing the source array", () => {
    const original = rows.map((row) => row.id);
    viewOrders(rows, { from: "2026-11-05", to: "2026-11-30" }, "profit-desc");
    assert.deepEqual(rows.map((row) => row.id), original);
  });
  test("combines with search-like prefiltered rows", () => {
    const pref = rows.filter((row) => ["start", "after"].includes(row.id));
    assert.deepEqual(
      viewOrders(pref, { from: "2026-11-05", to: "2026-12-27" }, "date-desc").map((row) => row.id),
      ["after", "start"],
    );
  });

  console.log(`\n${passed} order date-filter checks passed.`);
} finally {
  await rm(workDir, { recursive: true, force: true });
}
