"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { isoDateToShort, todayIso } from "@/lib/format";
import { normalizeOrderDateRange, orderDateRangeLabel, type OrderDateRange } from "@/lib/orders";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

type CalendarMonth = { year: number; month: number };

function parseIsoDate(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month ||
    parsed.getUTCDate() !== day
  ) return null;
  return { year, month, day };
}

function toIsoDate(year: number, month: number, day: number) {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function monthFromIso(value: string, fallback: string): CalendarMonth {
  const parsed = parseIsoDate(value) ?? parseIsoDate(fallback) ?? { year: 2026, month: 0, day: 1 };
  return { year: parsed.year, month: parsed.month };
}

export function OrderDateFilter({
  range,
  onApply,
}: {
  range: OrderDateRange | null;
  onApply: (range: OrderDateRange | null) => void;
}) {
  const today = todayIso();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<OrderDateRange>(() => range ?? { from: today, to: today });
  const [activeField, setActiveField] = useState<"from" | "to">("from");
  const [view, setView] = useState<CalendarMonth>(() => monthFromIso(range?.from ?? today, today));
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const openCalendar = () => {
    const initial = range ?? { from: todayIso(), to: todayIso() };
    setDraft(initial);
    setActiveField("from");
    setView(monthFromIso(initial.from, todayIso()));
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const cells = useMemo(() => {
    const daysInMonth = new Date(Date.UTC(view.year, view.month + 1, 0)).getUTCDate();
    const firstWeekday = new Date(Date.UTC(view.year, view.month, 1)).getUTCDay();
    const totalCells = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
    return Array.from({ length: totalCells }, (_, index) => {
      const day = index - firstWeekday + 1;
      if (day < 1 || day > daysInMonth) return null;
      return { day, iso: toIsoDate(view.year, view.month, day) };
    });
  }, [view]);

  const yearOptions = useMemo(() => {
    const currentYear = parseIsoDate(today)?.year ?? new Date().getFullYear();
    const highest = Math.max(currentYear + 5, view.year);
    const lowest = Math.min(1990, view.year);
    return Array.from({ length: highest - lowest + 1 }, (_, index) => highest - index);
  }, [today, view.year]);

  const shiftMonth = (delta: number) => {
    setView((current) => {
      const next = new Date(Date.UTC(current.year, current.month + delta, 1));
      return { year: next.getUTCFullYear(), month: next.getUTCMonth() };
    });
  };

  const chooseDay = (iso: string) => {
    if (activeField === "from") {
      setDraft((current) => ({ from: iso, to: iso > current.to ? iso : current.to }));
    } else {
      setDraft((current) => ({ from: iso < current.from ? iso : current.from, to: iso }));
    }
  };

  const applyDraft = () => {
    onApply(normalizeOrderDateRange(draft.from, draft.to));
    setOpen(false);
  };

  const clearRange = () => {
    onApply(null);
    setOpen(false);
  };

  return (
    <div className="date-filter" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`filter-chip date-filter-trigger${range ? " active" : ""}`}
        aria-label="Filter orders by date"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openCalendar())}
      >
        <CalendarDays size={14} aria-hidden="true" />
        <span className="date-filter-label">{orderDateRangeLabel(range)}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>

      {open && (
        <div className="date-filter-popover" role="dialog" aria-label="Choose order date range">
          <div className="date-filter-fields">
            <button
              type="button"
              className={`date-filter-field${activeField === "from" ? " active" : ""}`}
              aria-pressed={activeField === "from"}
              onClick={() => setActiveField("from")}
            >
              <small>From</small>
              <b>{isoDateToShort(draft.from) || "Select date"}</b>
            </button>
            <span className="date-filter-arrow" aria-hidden="true">→</span>
            <button
              type="button"
              className={`date-filter-field${activeField === "to" ? " active" : ""}`}
              aria-pressed={activeField === "to"}
              onClick={() => setActiveField("to")}
            >
              <small>To</small>
              <b>{isoDateToShort(draft.to) || "Select date"}</b>
            </button>
          </div>

          <div className="date-filter-nav">
            <button type="button" className="date-filter-nav-button" aria-label="Previous month" onClick={() => shiftMonth(-1)}>
              <ChevronLeft size={15} />
            </button>
            <div className="date-filter-selects">
              <select
                aria-label="Calendar month"
                value={view.month}
                onChange={(event) => setView((current) => ({ ...current, month: Number(event.target.value) }))}
              >
                {MONTH_NAMES.map((name, index) => (
                  <option key={name} value={index}>{name}</option>
                ))}
              </select>
              <select
                aria-label="Calendar year"
                value={view.year}
                onChange={(event) => setView((current) => ({ ...current, year: Number(event.target.value) }))}
              >
                {yearOptions.map((year) => (
                  <option key={year} value={year}>{year}</option>
                ))}
              </select>
            </div>
            <button type="button" className="date-filter-nav-button" aria-label="Next month" onClick={() => shiftMonth(1)}>
              <ChevronRight size={15} />
            </button>
          </div>

          <div className="date-filter-weekdays" aria-hidden="true">
            {WEEKDAYS.map((day) => <span key={day}>{day}</span>)}
          </div>
          <div className="date-filter-days" role="grid" aria-label={`${MONTH_NAMES[view.month]} ${view.year}`}>
            {cells.map((cell, index) => {
              if (!cell) return <span key={`blank-${index}`} className="date-filter-blank" aria-hidden="true" />;
              const isStart = cell.iso === draft.from;
              const isEnd = cell.iso === draft.to;
              const inRange = cell.iso > draft.from && cell.iso < draft.to;
              const classes = [
                "date-filter-day",
                isStart || isEnd ? "selected" : "",
                isStart ? "range-start" : "",
                isEnd ? "range-end" : "",
                inRange ? "in-range" : "",
                cell.iso === today ? "today" : "",
              ].filter(Boolean).join(" ");
              return (
                <button
                  key={cell.iso}
                  type="button"
                  className={classes}
                  data-date={cell.iso}
                  aria-label={isoDateToShort(cell.iso)}
                  aria-pressed={isStart || isEnd}
                  aria-current={cell.iso === today ? "date" : undefined}
                  onClick={() => chooseDay(cell.iso)}
                >
                  {cell.day}
                </button>
              );
            })}
          </div>

          <div className="date-filter-footer">
            <button type="button" className="date-filter-reset" onClick={clearRange}>All dates</button>
            <div className="date-filter-actions">
              <button type="button" className="button secondary compact date-filter-cancel" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button type="button" className="button primary compact date-filter-ok" onClick={applyDraft}>
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
