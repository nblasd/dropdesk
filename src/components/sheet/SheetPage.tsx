import type { ReactNode } from "react";
import type { Client, CustomTable, Sheet } from "@/lib/types";
import { ClientContextBar } from "./ClientContextBar";
import { DataTable } from "./DataTable";
import { OrderTotals, type OrderTotalsValue } from "./OrderTotals";
import { SheetSummary } from "./SheetSummary";
import { SheetTabs } from "./SheetTabs";
import { SupplierPrices } from "./SupplierPrices";
import { TableFooter } from "./TableFooter";
import { TableToolbar } from "./TableToolbar";
import type { AttributionResolver, RowHandlers } from "./types";

type SheetPageProps = {
  supplierStock?: ReactNode;
  supplierPrice?: { clientId: string; cacheScope: string; getToken: () => Promise<string | null> };
  current?: Client;
  workspaceScope: boolean;
  sheet: Sheet;
  activeCustomTables: CustomTable[];
  customTable?: CustomTable;
  items?: Record<string, any[]>;
  displaySheet: string;
  rows: Record<string, any>[];
  filtered: Record<string, any>[];
  selectedRows: string[];
  allVisibleSelected: boolean;
  sourceFilter: string;
  ordersTotals: OrderTotalsValue | null;
  sharedRowsReady: boolean;
  labelsReady: boolean;
  syncState: "idle" | "saving" | "saved" | "error";
  syncError: string;
  query: string;
  handlers: RowHandlers;
  attributionFor: AttributionResolver;
  onSelectSheet: (tab: Sheet) => void;
  onImport: () => void;
  onOpenSettings: () => void;
  onSourceFilterChange: (value: string) => void;
  onClearFilters: () => void;
  onDeleteSelected: () => void;
  onExport: () => void;
  onAddRow: () => void;
  onRetrySync: () => void;
  onShowToast: (message: string) => void;
};

export function SheetPage({
  supplierStock,
  supplierPrice,
  current,
  workspaceScope,
  sheet,
  activeCustomTables,
  customTable,
  items,
  displaySheet,
  rows,
  filtered,
  selectedRows,
  allVisibleSelected,
  sourceFilter,
  ordersTotals,
  sharedRowsReady,
  labelsReady,
  syncState,
  syncError,
  query,
  handlers,
  attributionFor,
  onSelectSheet,
  onImport,
  onOpenSettings,
  onSourceFilterChange,
  onClearFilters,
  onDeleteSelected,
  onExport,
  onAddRow,
  onRetrySync,
  onShowToast,
}: SheetPageProps) {
  return (
    <>
      <ClientContextBar current={current} onOpenSettings={onOpenSettings} />
      <SheetTabs
        sheet={sheet}
        workspaceScope={workspaceScope}
        activeCustomTables={activeCustomTables}
        items={items}
        onSelect={onSelectSheet}
        onImport={onImport}
      />
      <SheetSummary
        displaySheet={displaySheet}
        sheet={sheet}
        customTable={customTable}
        workspaceScope={workspaceScope}
        sharedRowsReady={sharedRowsReady}
        labelsReady={labelsReady}
        syncState={syncState}
        syncError={syncError}
        onRetrySync={onRetrySync}
      />
      {supplierStock && <details className="supplier-stock-options"><summary>Optional stock checks (API)</summary>{supplierStock}</details>}
      <TableToolbar
        sheet={sheet}
        customTable={customTable}
        filteredCount={filtered.length}
        selectedCount={selectedRows.length}
        sourceFilter={sourceFilter}
        onSourceFilterChange={onSourceFilterChange}
        onDeleteSelected={onDeleteSelected}
        onExport={onExport}
        onAddRow={onAddRow}
        onClearFilters={onClearFilters}
        onShowToast={onShowToast}
      />
      {ordersTotals && <OrderTotals totals={ordersTotals} />}
      <SupplierPrices key={supplierPrice?.cacheScope ?? sheet} rows={supplierPrice ? rows : []} {...supplierPrice}>
        <DataTable
          sheet={sheet}
          customTable={customTable}
          filtered={filtered}
          query={query}
          workspaceScope={workspaceScope}
          handlers={{ ...handlers, allSelected: allVisibleSelected, selectedRows }}
          attributionFor={attributionFor}
          onAddRow={onAddRow}
        />
      </SupplierPrices>
      <TableFooter filteredCount={filtered.length} totalCount={rows.length} />
    </>
  );
}
