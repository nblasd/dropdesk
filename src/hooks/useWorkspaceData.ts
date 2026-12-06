"use client";

import { usdAmountCents } from "@/lib/supplier-price";
import { isAliExpressListing } from "@/lib/supplier-monitor";
import { aliExpressProductId } from "@/lib/supplier-stock";

import { useEffect, useMemo, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

import { emptyClientData, emptyWorkspaceData, isLegacyDemoClient, WORKSPACE_SCOPE_ID } from "@/lib/constants";
import { errorText } from "@/lib/errors";
import { isHttpUrl, isoDateToShort, sourceFromUrl } from "@/lib/format";
import { isOrderEarningsAuto, normalizeOrderRow, orderDraftTemplate, orderEarnings, orderEarningsValue, orderMonths, orderNetProfit, previousOrderMonth, viewOrders, type OrderSort } from "@/lib/orders";
import { parseCsv } from "@/lib/csv";
import type { Attribution, Client, CustomTable, Sheet, UserRole, WorkspaceData } from "@/lib/types";
import type { AuthApi } from "@/hooks/useAuth";
import type { TeamApi } from "@/hooks/useTeam";
import type { WorkspaceDialogsApi } from "@/hooks/useWorkspaceDialogs";

type Options = {
  auth: AuthApi;
  team: TeamApi;
  dialogs: WorkspaceDialogsApi;
  toast: (message: string) => void;
};

const emptyRows: WorkspaceData[string][string] = [];

// Clients used to own a Product hunting table each. Product research now lives
// in the single shared workspace table, so fold any leftover client rows into it
// (de-duplicating by product id) as data loads.
// A row's storage key is not its business id. Orders are keyed by eBay order id
// and listings by LST-xxxx, so using those as the database primary key meant the
// same order id in two clients overwrote one row and moved it between clients.
const newRowKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `row-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const migrateClientProducts = (input: WorkspaceData): WorkspaceData => {
  const next: WorkspaceData = { ...input };
  const shared = { ...emptyWorkspaceData(), ...(next[WORKSPACE_SCOPE_ID] ?? {}) };
  const sharedProducts = Array.isArray(shared["Product hunting"]) ? shared["Product hunting"] : [];
  const products: Record<string, any>[] = [];
  const seen = new Set<string>();
  const add = (row: Record<string, any>) => {
    const key = String(row?.__rowId ?? row?.id ?? "");
    if (key && seen.has(key)) return;
    if (key) seen.add(key);
    products.push(row);
  };
  sharedProducts.forEach(add);
  Object.entries(next).forEach(([id, sheets]) => {
    if (id === WORKSPACE_SCOPE_ID) return;
    const clientSheets = { ...sheets };
    const clientProducts = Array.isArray(clientSheets["Product hunting"]) ? clientSheets["Product hunting"] : [];
    delete clientSheets["Product hunting"];
    clientProducts.forEach(add);
    next[id] = clientSheets;
  });
  next[WORKSPACE_SCOPE_ID] = { ...shared, "Product hunting": products };
  return next;
};

export function useWorkspaceData({ auth, team, dialogs, toast }: Options) {
  const { supabase, userId, userEmail, setUserPublicId } = auth;
  const {
    memberships,
    setMemberships,
    selectedWorkspaceId,
    setSelectedWorkspaceId,
    setUserWorkspaceId,
    userWorkspaceId,
    userRole,
    setUserRole,
    setWorkspaceMembers,
    setWorkspaceMembersError,
    setWorkspaceMembersWarning,
    refreshWorkspaceMembers,
    setSharedRowsReady,
  } = team;

  const [clients, setClients] = useState<Client[]>([]);
  const [active, setActive] = useState(WORKSPACE_SCOPE_ID);
  const [sheet, setSheet] = useState<Sheet>("Overview");
  const [data, setData] = useState<WorkspaceData>({});
  const [customTables, setCustomTables] = useState<Record<string, CustomTable[]>>({});
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState("All sources");
  const [orderMonth, setOrderMonth] = useState("");
  const [orderSort, setOrderSort] = useState<OrderSort>("default");
  const [selectedRows, setSelectedRows] = useState<string[]>([]);
  const [syncState, setSyncState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [syncError, setSyncError] = useState("");
  const [syncAttempt, setSyncAttempt] = useState(0);
  const saveSeq = useRef(0);
  const lastSyncError = useRef("");

  const canWriteWorkspace = !userEmail || userRole !== "viewer";
  const visibleClients = selectedWorkspaceId ? clients.filter((c) => c.workspace_id === selectedWorkspaceId) : clients;
  const visibleData: WorkspaceData = selectedWorkspaceId
    ? Object.fromEntries(visibleClients.map((c) => [c.id, data[c.id] ?? emptyClientData()]))
    : data;
  const workspaceScope = active === WORKSPACE_SCOPE_ID;
  const workspaceScopeClient: Client = {
    id: WORKSPACE_SCOPE_ID,
    name: "Workspace products",
    initials: "WP",
    color: "#dfe8e1",
    store: "Shared across the workspace · not tied to a client",
    workspace_id: selectedWorkspaceId ?? undefined,
  };
  const current = workspaceScope ? workspaceScopeClient : (visibleClients.find((c) => c.id === active) ?? visibleClients[0]);
  // Owners always have the shared table; members need an explicit grant (undefined = older DB without the column).
  const sharedTableAccess =
    userRole === "owner" || memberships.find((m) => m.workspace_id === (selectedWorkspaceId ?? userWorkspaceId))?.shared_table_access !== false;

  useEffect(() => {
    try {
      const saved = localStorage.getItem("dropdesk-demo");
      if (saved) {
        const parsed = JSON.parse(saved);
        const savedClients: Client[] = Array.isArray(parsed.clients) ? parsed.clients.filter((c: Client) => !isLegacyDemoClient(c.id)) : [];
        const savedClientIds = new Set(savedClients.map((c) => c.id));
        const savedData = migrateClientProducts(
          Object.fromEntries(
            Object.entries(parsed.data ?? {}).filter(([id]) => savedClientIds.has(id) || id === WORKSPACE_SCOPE_ID),
          ) as WorkspaceData,
        );
        Object.values(savedData).forEach((sheets) => {
          if (Array.isArray(sheets.Orders)) sheets.Orders = sheets.Orders.map(normalizeOrderRow);
        });
        const savedTables = Object.fromEntries(Object.entries(parsed.customTables ?? {}).filter(([id]) => savedClientIds.has(id))) as Record<
          string,
          CustomTable[]
        >;
        setClients(savedClients);
        setData(savedData);
        setCustomTables(savedTables);
        const initialActive = savedClientIds.has(parsed.active) ? parsed.active : (savedClients[0]?.id ?? WORKSPACE_SCOPE_ID);
        setActive(initialActive);
        localStorage.setItem(
          "dropdesk-demo",
          JSON.stringify({ clients: savedClients, data: savedData, customTables: savedTables, active: initialActive }),
        );
      }
    } catch {}
  }, []);

  useEffect(() => {
    setSelectedRows([]);
  }, [active, sheet]);

  useEffect(() => {
    try {
      localStorage.setItem("dropdesk-demo", JSON.stringify({ clients, data, customTables, active }));
    } catch {}
  }, [clients, data, customTables, active]);

  // Autosave used to ignore every Supabase error, so a failed cloud write looked
  // identical to a successful one until the page was reloaded. Record the
  // outcome, tell the user once per distinct failure, and let them retry.
  useEffect(() => {
    if (!supabase || !userId) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const seq = ++saveSeq.current;
      setSyncState("saving");
      const failures: { where: string; error: unknown }[] = [];
      try {
        const clientRows = clients.filter((c) => c.workspace_id && c.user_id === userId).map((c) => ({ ...c, user_id: userId }));
        if (clientRows.length) {
          const { error } = await supabase.from("clients").upsert(clientRows, { onConflict: "id" });
          if (error) failures.push({ where: "clients", error });
        }
        const workspaceRows = Object.entries(data)
          .flatMap(([clientId, sheets]) =>
            Object.entries(sheets).flatMap(([sheetName, records]) =>
              (records as any[]).map((r) => {
                const { __rowId: _rowId, __createdBy, ...payload } = r;
                const shared = clientId === WORKSPACE_SCOPE_ID;
                return {
                  // Storage key, not the eBay/listing id, so two clients can hold
                  // the same order id without overwriting each other's row.
                  id: String(r.__rowId ?? r.id),
                  user_id: __createdBy ?? userId,
                  client_id: shared ? null : clientId,
                  workspace_id: shared ? (selectedWorkspaceId ?? null) : null,
                  sheet: sheetName,
                  payload,
                  updated_at: new Date().toISOString(),
                };
              }),
            ),
          )
          .filter((row) => row.client_id !== null || row.workspace_id !== null);
        if (workspaceRows.length) {
          const { error: rowsError } = await supabase.from("workspace_rows").upsert(workspaceRows, { onConflict: "id" });
          if (rowsError && (rowsError.code === "42703" || rowsError.code === "PGRST204")) {
            // Shared-table migration not applied yet: save per-client rows the old way.
            const legacyRows = workspaceRows
              .filter((row) => row.client_id !== null)
              .map((row) => ({
                id: row.id,
                user_id: row.user_id,
                client_id: row.client_id,
                sheet: row.sheet,
                payload: row.payload,
                updated_at: row.updated_at,
              }));
            if (legacyRows.length) {
              const { error: legacyError } = await supabase.from("workspace_rows").upsert(legacyRows, { onConflict: "id" });
              if (legacyError) failures.push({ where: "workspace_rows", error: legacyError });
            }
          } else if (rowsError) {
            failures.push({ where: "workspace_rows", error: rowsError });
          }
        }
        const tables = Object.entries(customTables).flatMap(([clientId, clientTables]) =>
          clientTables.map((t) => ({
            id: t.id,
            user_id: userId,
            client_id: clientId,
            name: t.name,
            columns: t.columns,
            rows: t.rows,
            updated_at: new Date().toISOString(),
          })),
        );
        if (tables.length) {
          const { error } = await supabase.from("workspace_tables").upsert(tables, { onConflict: "id" });
          if (error) failures.push({ where: "workspace_tables", error });
        }
      } catch (error) {
        failures.push({ where: "network", error });
      }
      // A newer edit already started saving; let that attempt own the status.
      if (cancelled || seq !== saveSeq.current) return;
      if (!failures.length) {
        lastSyncError.current = "";
        setSyncError("");
        setSyncState("saved");
        return;
      }
      const message = errorText(failures[0].error, "unknown error");
      console.error("[Dropdesk][sync.save] failed", {
        where: failures.map((failure) => failure.where).join(", "),
        error: failures[0].error,
      });
      setSyncState("error");
      setSyncError(message);
      if (lastSyncError.current !== message) {
        lastSyncError.current = message;
        toast(`Changes are not saved to the cloud: ${message}`);
      }
    }, 700);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [supabase, userId, selectedWorkspaceId, clients, data, customTables, syncAttempt, toast]);

  const retrySync = () => setSyncAttempt((attempt) => attempt + 1);

  const loadWorkspace = async (sb: SupabaseClient, uid: string, preferredWorkspaceId?: string | null): Promise<boolean> => {
    const clientResult = await sb.from("clients").select("id,name,initials,color,store,workspace_id,user_id,visibility").is("archived_at", null);
    const [tableResult, membershipResult, profileResult] = await Promise.all([
      sb.from("workspace_tables").select("id,client_id,name,columns,rows").is("deleted_at", null),
      sb.from("workspace_members").select("workspace_id,role,shared_table_access").eq("user_id", uid).order("created_at"),
      sb.from("user_profiles").select("public_id").eq("user_id", uid).maybeSingle(),
    ]);
    const loadRows = async (includeWorkspaceId: boolean) => {
      const batchSize = 250;
      const data: { id: string; user_id: string; client_id: string | null; workspace_id?: string; sheet: string; payload: Record<string, unknown> }[] = [];
      let after: string | undefined;
      do {
        const table = sb.from("workspace_rows");
        const query = (includeWorkspaceId
          ? table.select("id,user_id,client_id,workspace_id,sheet,payload")
          : table.select("id,user_id,client_id,sheet,payload")).is("deleted_at", null).order("id").limit(batchSize);
        const { data: batch, error } = await (after ? query.gt("id", after) : query);
        if (error) return { data: null, error };
        data.push(...batch);
        after = batch.length === batchSize ? batch.at(-1)?.id : undefined;
      } while (after);
      return { data, error: null };
    };
    let rowResult = await loadRows(true);
    if (rowResult.error && (rowResult.error.code === "42703" || rowResult.error.code === "PGRST204")) {
      // Shared-table migration not applied yet: keep the app working with client rows only.
      rowResult = await loadRows(false);
      setSharedRowsReady(false);
    }
    if (profileResult.error)
      console.error("[Dropdesk][profile.load] failed", {
        code: profileResult.error.code,
        message: profileResult.error.message,
        details: profileResult.error.details,
        hint: profileResult.error.hint,
      });
    setUserPublicId(profileResult.data?.public_id ?? "");
    if (clientResult.error || rowResult.error || membershipResult.error) {
      console.error("[Dropdesk][workspace.load] failed", {
        userId: uid,
        clients: clientResult.error && {
          code: clientResult.error.code,
          message: clientResult.error.message,
          details: clientResult.error.details,
          hint: clientResult.error.hint,
        },
        rows: rowResult.error && {
          code: rowResult.error.code,
          message: rowResult.error.message,
          details: rowResult.error.details,
          hint: rowResult.error.hint,
        },
        memberships: membershipResult.error && {
          code: membershipResult.error.code,
          message: membershipResult.error.message,
          details: membershipResult.error.details,
          hint: membershipResult.error.hint,
        },
      });
      toast("Could not load your workspace access. Apply the workspace access migrations in Supabase.");
      return false;
    }
    const loadedMemberships = (membershipResult.data ?? []) as { workspace_id: string; role: UserRole; shared_table_access?: boolean }[];
    setMemberships(loadedMemberships);
    const workspaceIds = loadedMemberships.map((m) => m.workspace_id);
    const ownerWorkspace = loadedMemberships.find((m) => m.role === "owner");
    const savedWorkspaceId = typeof window !== "undefined" ? localStorage.getItem("dropdesk-selected-workspace") : null;
    const initialWorkspaceId =
      (preferredWorkspaceId && workspaceIds.includes(preferredWorkspaceId) ? preferredWorkspaceId : null) ??
      (savedWorkspaceId && workspaceIds.includes(savedWorkspaceId) ? savedWorkspaceId : null) ??
      ownerWorkspace?.workspace_id ??
      workspaceIds[0] ??
      null;
    if (!initialWorkspaceId) {
      setWorkspaceMembers([]);
      toast("This account has no workspace yet. Apply the workspace repair migration in Supabase, then reload.");
      return false;
    }
    const initialRole = loadedMemberships.find((m) => m.workspace_id === initialWorkspaceId)?.role ?? "viewer";
    setUserWorkspaceId(initialWorkspaceId);
    setUserRole(initialRole);
    setSelectedWorkspaceId(initialWorkspaceId);
    if (typeof window !== "undefined") localStorage.setItem("dropdesk-selected-workspace", initialWorkspaceId);
    if (tableResult.error) toast("Custom table cloud sync needs the workspace_tables migration in Supabase.");
    const allClients = (clientResult.data ?? []) as Client[];
    if (initialRole === "owner") await refreshWorkspaceMembers(sb, initialWorkspaceId);
    else {
      setWorkspaceMembers([]);
      setWorkspaceMembersError("");
      setWorkspaceMembersWarning("");
    }
    const remoteClients = allClients.map((client) =>
      !client.workspace_id && client.user_id === uid && initialRole === "owner" ? { ...client, workspace_id: initialWorkspaceId } : client,
    );
    const next: WorkspaceData = {};
    remoteClients.forEach((c) => {
      next[c.id] = emptyClientData();
    });
    // Shared workspace table (no client) lives under a sentinel key.
    next[WORKSPACE_SCOPE_ID] = emptyWorkspaceData();
    rowResult.data?.forEach((row) => {
      if (row.client_id === null || row.client_id === undefined) {
        if (row.workspace_id === initialWorkspaceId && row.sheet === "Product hunting")
          next[WORKSPACE_SCOPE_ID]["Product hunting"].push({ ...row.payload, __rowId: row.id, __createdBy: row.user_id });
        return;
      }
      if (!next[row.client_id]) return;
      // Legacy per-client product rows now belong to the shared table.
      if (row.sheet === "Product hunting") {
        next[WORKSPACE_SCOPE_ID]["Product hunting"].push({ ...row.payload, __rowId: row.id, __createdBy: row.user_id });
        return;
      }
      if (row.sheet in next[row.client_id])
        next[row.client_id][row.sheet as Exclude<Sheet, "Overview">].push({ ...row.payload, __rowId: row.id, __createdBy: row.user_id });
    });
    Object.values(next).forEach((sheets) => {
      if (Array.isArray(sheets.Orders)) sheets.Orders = sheets.Orders.map(normalizeOrderRow);
    });
    const migrated = migrateClientProducts(next);
    const nextTables: Record<string, CustomTable[]> = {};
    tableResult.data?.forEach((table: any) => {
      if (next[table.client_id]) {
        (nextTables[table.client_id] ??= []).push({
          id: table.id,
          name: table.name,
          columns: Array.isArray(table.columns) ? table.columns : [],
          rows: Array.isArray(table.rows) ? table.rows : [],
        });
      }
    });
    setClients(remoteClients);
    setData(migrated);
    setCustomTables(nextTables);
    // With no clients yet, land on the shared table so the workspace is still usable.
    setActive(remoteClients[0]?.id ?? WORKSPACE_SCOPE_ID);
    if (!remoteClients.length) setSheet("Product hunting");
    return true;
  };

  const items = current ? data[current.id] : undefined;
  const activeCustomTables = current ? (customTables[current.id] ?? []) : [];
  const customTable = activeCustomTables.find((t) => t.id === sheet);
  const displaySheet = customTable?.name ?? sheet;
  const rows = customTable?.rows ?? (sheet !== "Overview" ? items?.[sheet] : undefined) ?? emptyRows;
  const isOrders = sheet === "Orders" && !customTable;
  const activeOrderMonth = orderMonth === "last-month" ? previousOrderMonth() : orderMonth;
  const availableOrderMonths = useMemo(() => isOrders ? orderMonths(rows, orderMonth === "last-month" ? "" : orderMonth) : [], [isOrders, rows, orderMonth]);
  const rowKey = (row: Record<string, any>) => String(row.__rowId ?? row.id);
  const filtered = useMemo(() => {
    const matching = rows.filter((r: Record<string, unknown>) => {
      const text = Object.values(r).join(" ").toLowerCase();
      return text.includes(query.toLowerCase()) && (sourceFilter === "All sources" || r.source === sourceFilter);
    });
    return isOrders ? viewOrders(matching, activeOrderMonth, orderSort) : matching;
  }, [rows, query, sourceFilter, isOrders, activeOrderMonth, orderSort]);
  const allOrders = Object.values(visibleData).flatMap((d) => d.Orders || []);
  const orderProfit = allOrders.reduce((a, r) => a + r.profit, 0);
  const listingsCount = Object.values(visibleData).flatMap((d) => d.Listings || []).length;
  const ordersTotals = useMemo(() => {
    if (!isOrders || (!rows.length && !activeOrderMonth)) return null;
    const list = filtered;
    const sum = (pick: (row: Record<string, any>) => unknown) => list.reduce((total, row) => total + (Number(pick(row)) || 0), 0);
    return {
      count: list.length,
      quantity: sum((row) => row.quantity),
      sales: sum((row) => row.sale),
      fees: sum((row) => (Number(row.fee) || 0) + (Number(row.adFees) || 0)),
      earnings: sum((row) => orderEarningsValue(row)),
      investment: sum((row) => row.cost),
      profit: sum((row) => orderNetProfit(row)),
    };
  }, [isOrders, rows.length, activeOrderMonth, filtered]);

  const changeOrderMonth = (month: string) => {
    setOrderMonth(month);
    // A new month is a different set of records for bulk actions.
    setSelectedRows([]);
  };

  const attributionFor = (createdBy?: string | null): Attribution => {
    const isYou = !!createdBy && createdBy === userId;
    const known = createdBy ? team.memberLabels[createdBy] : undefined;
    const member = createdBy ? team.workspaceMembers.find((item) => item.user_id === createdBy) : undefined;
    const fallbackName = !userId ? "Guest" : isYou ? userEmail.split("@")[0] || "You" : "Team member";
    const name = known?.display_name || (member?.email ? member.email.split("@")[0] : "") || fallbackName;
    const initials =
      name
        .split(/[\s._-]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0])
        .join("")
        .toUpperCase()
        .slice(0, 2) || "TM";
    return {
      name: isYou && name !== "You" ? `${name} (you)` : name,
      initials,
      isYou,
      title: `Added by ${name}${known?.public_id ? ` · ${known.public_id}` : ""}`,
    };
  };

  const setRows = async (name: string, next: any[]): Promise<boolean> => {
    if (!canWriteWorkspace) {
      toast("Your role is read-only");
      return false;
    }
    if (!(customTable && name === customTable.id) && supabase && userId) {
      const prior = data[active]?.[name] ?? [];
      const remaining = new Set(next.map((row) => String(row.__rowId ?? row.id)));
      const removed = prior.map((row) => String(row.__rowId ?? row.id)).filter((id) => !remaining.has(id));
      if (removed.length) {
        const archived = { deleted_at: new Date().toISOString(), deleted_by: userId };
        // Postgres checks the SELECT policies against the *new* row too, so an
        // archive rejected by RLS must not disappear from the screen. Only drop
        // the row locally after Supabase confirms it.
        let archiveError: { code?: string; message?: string; details?: string; hint?: string } | null = null;
        try {
          const { error } = await (workspaceScope
            ? supabase.from("workspace_rows").update(archived).is("client_id", null).eq("workspace_id", selectedWorkspaceId).in("id", removed)
            : supabase.from("workspace_rows").update(archived).eq("client_id", active).in("id", removed));
          archiveError = error;
        } catch (error) {
          archiveError = { message: error instanceof Error ? error.message : String(error) };
        }
        if (archiveError) {
          console.error("[Dropdesk][rows.archive] failed", {
            workspaceId: selectedWorkspaceId,
            clientId: workspaceScope ? null : active,
            ids: removed,
            code: archiveError.code,
            message: archiveError.message,
            details: archiveError.details,
            hint: archiveError.hint,
          });
          toast(`Could not delete ${removed.length === 1 ? "this row" : "these rows"}: ${errorText(archiveError, "unknown error")}`);
          return false;
        }
      }
    }
    if (customTable && name === customTable.id)
      setCustomTables((prev) => ({ ...prev, [active]: (prev[active] ?? []).map((t) => (t.id === name ? { ...t, rows: next } : t)) }));
    else setData((prev) => ({ ...prev, [active]: { ...prev[active], [name]: next } }));
    return true;
  };

  const addClient = async () => {
    const name = dialogs.clientName.trim();
    if (!name) return;
    if (userEmail && userRole !== "owner") return toast("Only a workspace owner can create clients");
    const workspaceId = current?.workspace_id ?? selectedWorkspaceId ?? userWorkspaceId;
    if (userEmail && !workspaceId) return toast("Could not identify your workspace. Reload after applying the workspace repair migration.");
    const id = crypto.randomUUID();
    const initials = name
      .split(/\s+/)
      .slice(0, 2)
      .map((x) => x[0])
      .join("")
      .toUpperCase();
    const client: Client = {
      id,
      name,
      initials,
      color: ["#e6e7dc", "#f3ded8", "#dce8ef"][clients.length % 3],
      store: `${name.split(" ")[0]}’s Store`,
      workspace_id: workspaceId ?? undefined,
      user_id: userId ?? undefined,
      visibility: "selected",
    };
    dialogs.setClientBusy(true);
    try {
      if (supabase && userId) {
        const { error } = await supabase.from("clients").insert(client);
        if (error) throw error;
      }
      setClients([...clients, client]);
      setData({ ...data, [id]: emptyClientData() });
      setActive(id);
      setSheet("Overview");
      dialogs.setClientName("");
      dialogs.setModal(null);
      toast("Client workspace created");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Could not create client workspace");
    } finally {
      dialogs.setClientBusy(false);
    }
  };

  const saveClientSettings = () => {
    if (!dialogs.settingsDraft) return;
    if (userEmail && userRole !== "owner") return toast("Only a workspace owner can edit client settings");
    const name = dialogs.settingsDraft.name.trim();
    if (!name) return toast("Enter a client name");
    const store = dialogs.settingsDraft.store.trim() || `${name.split(" ")[0]}’s Store`;
    const initials = name
      .split(/\s+/)
      .slice(0, 2)
      .map((x) => x[0])
      .join("")
      .toUpperCase();
    setClients(clients.map((c) => (c.id === dialogs.settingsDraft!.id ? { ...c, name, store, initials, color: dialogs.settingsDraft!.color } : c)));
    dialogs.setModal(null);
    dialogs.setSettingsDraft(null);
    toast("Client updated");
  };

  const confirmDeleteClient = async () => {
    if (!dialogs.deleteTarget) return;
    const target = dialogs.deleteTarget;
    dialogs.setDeleteBusy(true);
    try {
      if (userEmail && userRole !== "owner") throw new Error("Only a workspace owner can archive clients");
      if (supabase && userId) {
        if (userRole !== "owner") throw new Error("Only a workspace owner can archive clients");
        const clientResult = await supabase
          .from("clients")
          .update({ archived_at: new Date().toISOString(), archived_by: userId })
          .eq("id", target.id)
          .select("id")
          .maybeSingle();
        if (clientResult.error || !clientResult.data) throw new Error("Could not archive this client");
      }
      const remaining = clients.filter((c) => c.id !== target.id);
      setClients(remaining);
      setData((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== target.id)));
      setCustomTables((previous) => Object.fromEntries(Object.entries(previous).filter(([id]) => id !== target.id)));
      if (active === target.id) {
        setActive(remaining[0]?.id ?? WORKSPACE_SCOPE_ID);
        setSheet("Overview");
      }
      dialogs.setDeleteTarget(null);
      dialogs.setModal(null);
      toast(`${target.name} was archived`);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Could not delete this client");
    } finally {
      dialogs.setDeleteBusy(false);
    }
  };

  const addProduct = () => {
    if (!canWriteWorkspace) return toast("Your role is read-only");
    const title = dialogs.productName.trim();
    const sourceUrl = dialogs.productSourceUrl.trim();
    const ebayUrl = dialogs.productEbayUrl.trim();
    const cost = Number(dialogs.supplierCost);
    const price = Number(dialogs.ebayPrice);
    if (!title || !sourceUrl || !active) return;
    if (!ebayUrl) {
      toast("Add the eBay product link");
      return;
    }
    if (!isHttpUrl(ebayUrl)) {
      toast("The eBay link must start with https://");
      return;
    }
    if (!Number.isFinite(cost) || cost < 0 || !Number.isFinite(price) || price < 0) {
      toast("Enter valid supplier and eBay prices");
      return;
    }
    const profit = +(price * 0.87 - cost).toFixed(2);
    const newProduct = {
      __rowId: newRowKey(),
      id: `P-${Math.floor(1000 + Math.random() * 9000)}`,
      title,
      source: dialogs.productSource,
      sourceUrl,
      ebayUrl,
      cost,
      price,
      profit,
      margin: price ? Math.round((profit / price) * 100) : 0,
      status: "Researching",
      date: new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" }),
      __createdBy: userId ?? undefined,
    };
    setRows("Product hunting", [newProduct, ...(data[active]?.["Product hunting"] ?? [])]);
    dialogs.setProductName("");
    dialogs.setProductSourceUrl("");
    dialogs.setProductEbayUrl("");
    dialogs.setProductSource("AliExpress");
    dialogs.setSupplierCost("");
    dialogs.setEbayPrice("");
    dialogs.setModal(null);
    toast("Product added to product hunting");
  };

  const addListing = () => {
    if (!canWriteWorkspace) return toast("Your role is read-only");
    const title = dialogs.listingTitle.trim();
    const sourceUrl = dialogs.listingSourceUrl.trim();
    if (!title || !sourceUrl || !active) return;
    if (!isHttpUrl(sourceUrl)) {
      toast("The source link must start with https://");
      return;
    }
    const source = sourceFromUrl(sourceUrl);
    const supplierPrice = isAliExpressListing({ source, sourceUrl }) ? dialogs.listingSourcePrice.trim() : "";
    if (supplierPrice && usdAmountCents(supplierPrice) === null) {
      toast("Enter a USD amount like 1.99, or leave the source price blank");
      return;
    }
    const listed = isoDateToShort(dialogs.listingListedDate);
    if (!listed) {
      toast("Choose the date the listing went live");
      return;
    }
    const newListing = {
      __rowId: newRowKey(),
      id: `LST-${Math.floor(1000 + Math.random() * 9000)}`,
      title,
      source,
      sourceUrl,
      ...(supplierPrice ? { supplierPrice } : {}),
      date: listed,
    };
    setRows("Listings", [newListing, ...(data[active]?.["Listings"] ?? [])]);
    dialogs.setListingTitle("");
    dialogs.setListingSourceUrl("");
    dialogs.setListingSourcePrice("");
    dialogs.setListingListedDate("");
    dialogs.setModal(null);
    toast("Listing added to the listing table");
  };

  const addOrder = () => {
    if (!canWriteWorkspace) return toast("Your role is read-only");
    if (!active) return;
    const item = dialogs.orderDraft.item.trim();
    if (!item) {
      toast("Add the item name");
      return;
    }
    const quantity = Math.floor(Number(dialogs.orderDraft.quantity));
    if (!Number.isFinite(quantity) || quantity < 1) {
      toast("Quantity must be at least 1");
      return;
    }
    const saleVal = Number(dialogs.orderDraft.subtotal),
      feeVal = Number(dialogs.orderDraft.transFee),
      adVal = Number(dialogs.orderDraft.adFees),
      costVal = Number(dialogs.orderDraft.cost);
    if ([saleVal, feeVal, adVal, costVal].some((value) => !Number.isFinite(value) || value < 0)) {
      toast("Enter valid money amounts");
      return;
    }
    const earningInput = dialogs.orderDraft.earnings.trim();
    const earnings = earningInput === "" ? +(saleVal - feeVal - adVal).toFixed(2) : Number(earningInput);
    if (!Number.isFinite(earnings)) {
      toast("Enter a valid order earning");
      return;
    }
    const ebayId = dialogs.orderDraft.orderId.trim();
    if (ebayId && (data[active]?.Orders ?? []).some((row) => String(row.id) === ebayId)) {
      toast("That eBay order ID already exists");
      return;
    }
    const id = ebayId || `23-10601-${Math.floor(10000 + Math.random() * 90000)}`;
    const order = {
      __rowId: newRowKey(),
      id,
      item,
      source: "AliExpress",
      sourceId: dialogs.orderDraft.sourceId.trim(),
      quantity,
      sale: saleVal,
      fee: feeVal,
      adFees: adVal,
      earnings,
      cost: costVal,
      profit: +(earnings - costVal).toFixed(2),
      status: "Processing",
      date: isoDateToShort(dialogs.orderDraft.date) || new Date().toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric" }),
    };
    setRows("Orders", [order, ...(data[active]?.Orders ?? [])]);
    dialogs.setOrderDraft(orderDraftTemplate());
    dialogs.setModal(null);
    toast("Order added to the order table");
  };

  const createTableFromImport = async () => {
    if (!canWriteWorkspace) {
      toast("Your role is read-only");
      return;
    }
    if (!active || !current) {
      toast("Create or select a client before importing a table");
      return;
    }
    dialogs.setImportBusy(true);
    try {
      if (!dialogs.importFile) throw new Error("Choose a CSV file to import");
      if (!dialogs.importFile.name.toLowerCase().endsWith(".csv")) throw new Error("Upload a .csv file");
      if (dialogs.importFile.size > 8_000_000) throw new Error("This file is too large to import at once (8 MB limit)");
      const csvText = await dialogs.importFile.text();
      const parsed = parseCsv(csvText);
      if (!parsed.columns.length) throw new Error("The spreadsheet needs a header row");
      const id = `table-${Date.now()}`;
      const table: CustomTable = {
        id,
        name: dialogs.importName.trim() || dialogs.importFile?.name.replace(/\.csv$/i, "") || "Imported table",
        columns: parsed.columns,
        rows: parsed.rows.map((record, index) => ({ __rowId: `${id}-row-${index + 1}`, ...record })),
      };
      setCustomTables((prev) => ({ ...prev, [active]: [...(prev[active] ?? []), table] }));
      setSheet(id);
      dialogs.setImportName("");
      dialogs.setImportFile(null);
      dialogs.setModal(null);
      toast(`Imported ${table.rows.length} rows`);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Spreadsheet import failed");
    } finally {
      dialogs.setImportBusy(false);
    }
  };

  const addRow = () => {
    if (!canWriteWorkspace) return toast("Your role is read-only");
    if (sheet === "Overview") return;
    if (sheet === "Product hunting") {
      dialogs.openProduct();
      return;
    }
    if (sheet === "Listings") {
      dialogs.openListing();
      return;
    }
    if (sheet === "Orders") {
      dialogs.openOrder();
      return;
    }
    if (customTable) {
      const row = { __rowId: `${sheet}-row-${Date.now()}`, ...Object.fromEntries(customTable.columns.map((column) => [column, ""])) };
      setRows(sheet, [row, ...rows]);
      toast("New row added");
      return;
    }
  };

  const beginEditRow = (row: Record<string, any>) => {
    if (!canWriteWorkspace) return toast("Your role is read-only");
    dialogs.setEditingRow(row);
    const priceFields = !customTable && sheet === "Listings"
      ? { supplierPrice: row.supplierPrice ?? "", supplierPriceObserved: row.supplierPriceObserved ?? "" } : {};
    dialogs.setEditDraft({ ...row, ...priceFields, ...(sheet === "Product hunting" ? { ebayUrl: row.ebayUrl ?? "" } : {}) });
    dialogs.setModal("edit");
  };

  const saveEditedRow = () => {
    if (!canWriteWorkspace) return toast("Your role is read-only");
    if (!dialogs.editingRow) return;
    const key = rowKey(dialogs.editingRow);
    const nextDraft = { ...dialogs.editDraft };
    if (!customTable && sheet === "Listings") {
      const oldUrl = dialogs.editingRow.sourceUrl;
      const newUrl = nextDraft.sourceUrl;
      const changedProduct = oldUrl !== newUrl && (!aliExpressProductId(newUrl) || aliExpressProductId(oldUrl) !== aliExpressProductId(newUrl));
      if (oldUrl !== newUrl && nextDraft.source === dialogs.editingRow.source) nextDraft.source = sourceFromUrl(newUrl);
      for (const field of ["supplierPrice", "supplierPriceObserved"]) {
        const value = isAliExpressListing(nextDraft) ? String(nextDraft[field] ?? "").trim() : "";
        if (value && usdAmountCents(value) === null) return toast("Enter a USD amount like 1.99, or leave the price blank");
        nextDraft[field] = value;
      }
      if (changedProduct) delete nextDraft.aliExpressVariant;
      if (changedProduct && nextDraft.supplierPriceObserved === String(dialogs.editingRow.supplierPriceObserved ?? "")) nextDraft.supplierPriceObserved = "";
      if (!nextDraft.supplierPriceObserved) delete nextDraft.supplierPriceObservedAt;
      else if (nextDraft.supplierPriceObserved !== String(dialogs.editingRow.supplierPriceObserved ?? "")) nextDraft.supplierPriceObservedAt = Date.now();
    }
    if (!customTable && sheet === "Product hunting") {
      if (!String(nextDraft.ebayUrl ?? "").trim()) {
        toast("Add the eBay product link before saving");
        return;
      }
      if (!isHttpUrl(String(nextDraft.ebayUrl))) {
        toast("The eBay link must start with https://");
        return;
      }
    }
    if (!customTable && sheet === "Product hunting") {
      nextDraft.profit = +(nextDraft.price * 0.87 - nextDraft.cost).toFixed(2);
      nextDraft.margin = nextDraft.price ? Math.round((nextDraft.profit / nextDraft.price) * 100) : 0;
    }
    if (!customTable && sheet === "Orders") {
      if (isOrderEarningsAuto(dialogs.editingRow)) nextDraft.earnings = orderEarnings(nextDraft);
      nextDraft.profit = orderNetProfit(nextDraft);
    }
    setRows(
      sheet,
      rows.map((row) => (rowKey(row) === key ? nextDraft : row)),
    );
    setSelectedRows((current) => current.filter((id) => id !== key));
    dialogs.setEditingRow(null);
    dialogs.setEditDraft({});
    dialogs.setModal(null);
    toast("Row updated");
  };

  const rowNoun = customTable ? "row" : sheet === "Orders" ? "order" : sheet === "Listings" ? "listing" : sheet === "Product hunting" ? "product" : "row";

  const requestDeleteRows = (targets: Record<string, any>[]) => {
    if (!targets.length) return;
    if (!canWriteWorkspace) return toast("Your role is read-only");
    dialogs.requestDeleteRows(targets);
  };

  const requestDeleteRow = (row: Record<string, any>) => requestDeleteRows([row]);

  const requestDeleteSelectedRows = () => requestDeleteRows(rows.filter((row) => selectedRows.includes(rowKey(row))));

  const confirmDeleteRows = async () => {
    const targets = dialogs.rowDeleteTarget;
    if (!targets.length) return;
    if (!canWriteWorkspace) return toast("Your role is read-only");
    const keys = new Set(targets.map((row) => rowKey(row)));
    dialogs.setRowDeleteBusy(true);
    try {
      const ok = await setRows(
        sheet,
        rows.filter((row) => !keys.has(rowKey(row))),
      );
      if (!ok) return;
      setSelectedRows((current) => current.filter((id) => !keys.has(id)));
      dialogs.closeRowDelete();
      toast(targets.length === 1 ? `${rowNoun[0].toUpperCase()}${rowNoun.slice(1)} deleted` : `${targets.length} rows deleted`);
    } finally {
      dialogs.setRowDeleteBusy(false);
    }
  };

  const toggleRowSelection = (key: string) =>
    setSelectedRows((current) => (current.includes(key) ? current.filter((id) => id !== key) : [...current, key]));

  const allVisibleSelected = filtered.length > 0 && filtered.every((row: any) => selectedRows.includes(rowKey(row)));

  const toggleVisibleSelection = () =>
    setSelectedRows(
      allVisibleSelected
        ? (current) => current.filter((id) => !filtered.some((row: any) => rowKey(row) === id))
        : Array.from(new Set([...selectedRows, ...filtered.map((row: any) => rowKey(row))])),
    );

  const updateCell = (rowIndex: number, key: string, value: string) => {
    if (!canWriteWorkspace) return toast("Your role is read-only");
    if (sheet === "Overview") return;
    const targetSheet = sheet;
    const next = [...rows];
    const old = { ...next[rowIndex] };
    if (customTable) {
      old[key] = value;
      next[rowIndex] = old;
      setRows(targetSheet, next);
      return;
    }
    const numeric = ["cost", "price", "sale", "fee", "earnings", "profit", "margin", "quantity", "adFees"].includes(key);
    if (targetSheet === "Listings" && key === "sourceUrl" && old.sourceUrl !== value) {
      old.source = sourceFromUrl(value);
      if (!aliExpressProductId(value) || aliExpressProductId(old.sourceUrl) !== aliExpressProductId(value)) {
        old.supplierPriceObserved = "";
        delete old.supplierPriceObservedAt;
        delete old.aliExpressVariant;
      }
    }
    old[key] = numeric ? parseFloat(value) || 0 : value;
    if (targetSheet === "Product hunting" && ["cost", "price"].includes(key)) {
      old.profit = +(old.price * 0.87 - old.cost).toFixed(2);
      old.margin = old.price ? Math.round((old.profit / old.price) * 100) : 0;
    }
    if (targetSheet === "Orders") {
      if (key !== "earnings" && isOrderEarningsAuto(next[rowIndex])) old.earnings = orderEarnings(old);
      old.profit = orderNetProfit(old);
    }
    next[rowIndex] = old;
    setRows(targetSheet, next);
  };

  const exportCsv = () => {
    if (sheet === "Overview") return;
    if (!rows.length) {
      toast("Add some rows before exporting");
      return;
    }
    const headers = customTable ? customTable.columns : Object.keys(rows[0]).filter((h) => h !== "id");
    const csv = [
      headers.join(","),
      ...rows.map((r: any) => headers.map((h) => `"${String(r[h] ?? "").replaceAll('"', '""')}"`).join(",")),
    ].join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${current?.name ?? "workspace"}-${(customTable?.name ?? sheet).toLowerCase().replaceAll(" ", "-")}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast("Spreadsheet export downloaded");
  };

  const reset = () => {
    setClients([]);
    setData({});
    setCustomTables({});
    setActive("");
    setSheet("Overview");
    setOrderMonth("");
    setOrderSort("default");
    setSyncState("idle");
    setSyncError("");
    lastSyncError.current = "";
  };

  return {
    clients,
    active,
    setActive,
    sheet,
    setSheet,
    data,
    customTables,
    query,
    setQuery,
    sourceFilter,
    setSourceFilter,
    selectedRows,
    setSelectedRows,
    syncState,
    syncError,
    retrySync,
    canWriteWorkspace,
    visibleClients,
    visibleData,
    workspaceScope,
    current,
    sharedTableAccess,
    items,
    activeCustomTables,
    customTable,
    displaySheet,
    rows,
    rowKey,
    filtered,
    allOrders,
    orderProfit,
    listingsCount,
    ordersTotals,
    orderView: isOrders ? { month: orderMonth, months: availableOrderMonths, sort: orderSort, onMonthChange: changeOrderMonth, onSortChange: setOrderSort } : undefined,
    allVisibleSelected,
    attributionFor,
    loadWorkspace,
    addClient,
    saveClientSettings,
    confirmDeleteClient,
    addProduct,
    addListing,
    addOrder,
    createTableFromImport,
    addRow,
    beginEditRow,
    saveEditedRow,
    requestDeleteRow,
    requestDeleteSelectedRows,
    confirmDeleteRows,
    toggleRowSelection,
    toggleVisibleSelection,
    updateCell,
    exportCsv,
    reset,
  };
}

export type WorkspaceDataApi = ReturnType<typeof useWorkspaceData>;
