import { ArrowDownToLine, ArrowDownUp, CalendarDays, ChevronDown, Filter, Plus, Settings2, X } from "lucide-react";
import type { OrderSort } from "@/lib/orders";
import type { CustomTable, Sheet } from "@/lib/types";

export type OrderViewControls = {
  month: string;
  months: { value: string; label: string }[];
  sort: OrderSort;
  onMonthChange: (month: string) => void;
  onSortChange: (sort: OrderSort) => void;
};

export function TableToolbar({
  sheet,
  customTable,
  filteredCount,
  selectedCount,
  sourceFilter,
  orderView,
  onSourceFilterChange,
  onDeleteSelected,
  onExport,
  onAddRow,
  onClearFilters,
  onShowToast,
}: {
  sheet: Sheet;
  customTable?: CustomTable;
  filteredCount: number;
  selectedCount: number;
  sourceFilter: string;
  orderView?: OrderViewControls;
  onSourceFilterChange: (value: string) => void;
  onDeleteSelected: () => void;
  onExport: () => void;
  onAddRow: () => void;
  onClearFilters: () => void;
  onShowToast: (message: string) => void;
}) {
  return (
    <div className={`table-toolbar${orderView ? " orders-toolbar" : ""}`}>
      <div className="toolbar-left">
        <div className="filter-chip">
          <Filter size={14} />
          <select value={sourceFilter} onChange={(event) => onSourceFilterChange(event.target.value)}>
            <option>All sources</option>
            <option>AliExpress</option>
            <option>Amazon</option>
            <option>Alibaba</option>
          </select>
          <ChevronDown size={13} />
        </div>
        {orderView ? <>
          <div className="filter-chip">
            <CalendarDays size={14} aria-hidden="true" />
            <select aria-label="Order month" value={orderView.month} onChange={(event) => orderView.onMonthChange(event.target.value)}>
              <option value="">All months</option>
              <option value="last-month">Last month</option>
              {orderView.months.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
            <ChevronDown size={13} aria-hidden="true" />
          </div>
          <div className="filter-chip">
            <ArrowDownUp size={14} aria-hidden="true" />
            <select aria-label="Sort orders" value={orderView.sort} onChange={(event) => orderView.onSortChange(event.target.value as OrderSort)}>
              <option value="default">Default order</option>
              <option value="date-desc">Newest date first</option>
              <option value="date-asc">Oldest date first</option>
              <option value="profit-desc">Highest profit first</option>
              <option value="profit-asc">Lowest profit first</option>
            </select>
            <ChevronDown size={13} aria-hidden="true" />
          </div>
        </> : (
          <button className="toolbar-filter" onClick={() => onShowToast("More filters coming soon")}>
            <Settings2 size={14} /> Filters
          </button>
        )}
        <button className="toolbar-filter" onClick={onClearFilters}>
          Clear
        </button>
      </div>

      <div className="toolbar-right">
        <span className="row-count">
          {filteredCount} {filteredCount === 1 ? "record" : "records"}
        </span>
        {selectedCount > 0 && (
          <button className="button danger compact" onClick={onDeleteSelected}>
            <X size={14} /> Delete {selectedCount} selected
          </button>
        )}
        <button className="button secondary compact" onClick={onExport}>
          <ArrowDownToLine size={14} /> Export CSV
        </button>
        <button className="button primary compact" onClick={onAddRow}>
          <Plus size={15} /> Add {customTable ? "row" : sheet === "Listings" ? "listing" : sheet === "Orders" ? "order" : "product"}
        </button>
      </div>
    </div>
  );
}
