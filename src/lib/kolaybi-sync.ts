import type { NumberFormat, WorkspaceRole } from "@/db/schema/app";
import type { JiraSyncError } from "./jira-sync";
import type { PropertyType } from "./property-types";
import { contentRole } from "./workspace-roles";

/**
 * Keeping databases in step with a company's books at KolayBi, one way, read through a workspace's
 * connection to KolayBi's MCP server (server/kolaybi-sync for setting up and reading,
 * server/jira-sync/run for the runs every synced database shares). No model is involved: the
 * server calls the connection's list tools itself. Pure, shared by the server, the import dialog
 * and the sync's dialog.
 *
 * One setup makes five databases, linked with each other: customers and suppliers, products,
 * accounts (cash, bank, card), invoices, and the money in and out of the accounts. Each is a sync
 * of its own, found again by `group`, so that how often and "Sync now" are the group's.
 *
 * The databases and their properties are named in KolayBi's own words, as a PostgreSQL sync's are
 * in its columns' names: the service speaks only Turkish, and the kinds and states it gives
 * ("Satış Faturası", "Ödenmedi") come in the same words.
 */

/** In the order they are read: what others link to first. */
export const KOLAYBI_TABLES = ["associates", "products", "vaults", "documents", "movements"] as const;
export type KolaybiTable = (typeof KOLAYBI_TABLES)[number];

/** The connection's tools a sync reads with. KolayBi's REST API as a connection has other ones. */
export const KOLAYBI_TOOLS = ["get_account_info", "list_associates", "list_products", "list_vaults", "list_commercial_docs", "get_commercial_doc", "list_vault_transactions"] as const;
export type KolaybiTool = (typeof KOLAYBI_TOOLS)[number];

/** The kinds of document that are read: invoices and their returns, not offers, orders, waybills or salaries. */
export const KOLAYBI_DOCUMENT_TYPES = ["sale_invoice", "sale_return_invoice", "purchase_invoice", "purchase_return_invoice"] as const;

/** Rows of a page. KolayBi says `truncated` when they didn't fit; then smaller pages are asked for, each a divisor of the last. */
export const KOLAYBI_PAGE_SIZES = [50, 25, 5, 1] as const;
/** Records of a list a sync takes at most. */
export const MAX_KOLAYBI_RECORDS = 20_000;
/** Up to this many, every run reads the whole list; past it, once a day, and in between what may have changed. */
export const KOLAYBI_ALWAYS_WHOLE = 1000;
export const KOLAYBI_WHOLE_EVERY_MS = 20 * 3_600_000;
/** How far back a run that isn't whole reads documents and movements, by their own date. */
export const KOLAYBI_RECENT_DAYS = 45;
/** Invoices a run looks up one by one: those that were open here and no longer are at KolayBi. */
export const MAX_KOLAYBI_LOOKUPS = 40;

export type KolaybiQuery = {
  connectionId: string;
  /** The company the connection's key opened when the sync was set up: another one's books never mix with it. */
  companyId: number;
  companyName: string;
  table: KolaybiTable;
  /** The databases set up together. */
  group: string;
  /** When the whole list was last read, and how many records it had. */
  wholeAt?: string | null;
  wholeCount?: number;
};

/** What a field of a record becomes: a property of this type under this name. */
type Field = { name: string; type: PropertyType; number?: NumberFormat };
const money: NumberFormat = { format: "number", decimals: 2 };

const LINK: Field = { name: "KolayBi bağlantısı", type: "url" };
/** Ticked on a row whose record the whole list no longer has. */
const GONE: Field = { name: "KolayBi'de yok", type: "checkbox" };
const KEY: Field = { name: "KolayBi ID", type: "text" };

/** Each database's properties, in the order they are made. */
export const KOLAYBI_FIELDS = {
  associates: {
    kind: { name: "Tip", type: "select" },
    balance: { name: "Bakiye", type: "number", number: money },
    side: { name: "Bakiye yönü", type: "select" },
    city: { name: "İl", type: "text" },
    code: { name: "Cari kodu", type: "text" },
    status: { name: "Durum", type: "select" },
    link: LINK,
    key: KEY,
    gone: GONE,
  },
  products: {
    kind: { name: "Tip", type: "select" },
    price: { name: "Satış fiyatı", type: "number", number: money },
    currency: { name: "Para birimi", type: "select" },
    vat: { name: "KDV %", type: "number" },
    stock: { name: "Stok", type: "number" },
    unit: { name: "Birim", type: "select" },
    code: { name: "Ürün kodu", type: "text" },
    barcode: { name: "Barkod", type: "text" },
    status: { name: "Durum", type: "select" },
    link: LINK,
    key: KEY,
    gone: GONE,
  },
  vaults: {
    kind: { name: "Tip", type: "select" },
    balance: { name: "Bakiye", type: "number", number: money },
    currency: { name: "Para birimi", type: "select" },
    link: LINK,
    key: KEY,
    gone: GONE,
  },
  documents: {
    associate: { name: "Cari", type: "relation" },
    kind: { name: "Tip", type: "select" },
    date: { name: "Tarih", type: "date" },
    due: { name: "Vade", type: "date" },
    total: { name: "Toplam", type: "number", number: money },
    paid: { name: "Ödenen", type: "number", number: money },
    remaining: { name: "Kalan", type: "number", number: money },
    currency: { name: "Para birimi", type: "select" },
    status: { name: "Ödeme durumu", type: "select" },
    link: LINK,
    key: KEY,
    gone: GONE,
  },
  movements: {
    associate: { name: "Cari", type: "relation" },
    vault: { name: "Hesap", type: "relation" },
    date: { name: "Tarih", type: "date" },
    side: { name: "Yön", type: "select" },
    amount: { name: "Tutar", type: "number", number: money },
    currency: { name: "Para birimi", type: "select" },
    kind: { name: "Tip", type: "select" },
    description: { name: "Açıklama", type: "text" },
    link: LINK,
    key: KEY,
    gone: GONE,
  },
} as const satisfies Record<KolaybiTable, Record<string, Field>>;

export const KOLAYBI_TITLES: Record<KolaybiTable, string> = {
  associates: "Cariler",
  products: "Ürün ve hizmetler",
  vaults: "Kasa, banka ve kartlar",
  documents: "Faturalar",
  movements: "Tahsilat ve ödemeler",
};
/** Which way a movement goes: KolayBi gives two amounts, in and out, of which one is zero. */
const MOVEMENT_SIDES = { in: "Giriş", out: "Çıkış" };
/** The view of the invoices that aren't paid in full. */
export const KOLAYBI_OPEN_VIEW = "Ödenmemiş";

/** Which database each relation points to. */
export const KOLAYBI_LINKS: Record<string, KolaybiTable> = { associate: "associates", vault: "vaults" };

export const kolaybiFields = (table: KolaybiTable) => Object.entries(KOLAYBI_FIELDS[table]) as [string, Field][];

/** The properties a sync writes, by field; ids in its database. */
export type KolaybiMapping = Record<string, string> & { key: string };

/**
 * Why a run didn't happen, in the codes every synced database uses: "unauthorized" (the key was
 * refused), "forbidden" (the connection may not be used for it, or KolayBi doesn't let its user
 * read this), "notFound" (the connection is gone, or opens another company now), "badQuery"
 * (KolayBi refused, or answered something that can't be read; lastErrorDetail says what),
 * "tooManyIssues" (more than MAX_KOLAYBI_RECORDS), "keyGone" (the KolayBi ID property is gone),
 * "unreachable" and "failed" (passing), and "runAsGone", "accessLost" as for Jira.
 */
export type KolaybiSyncError = JiraSyncError;

export type KolaybiSource = { id: string; name: string };

/** A sync as its dialog on the database shows it. */
export type KolaybiSyncView = {
  companyName: string;
  connectionId: string;
  /** The connection's name; null once it is gone. */
  connection: string | null;
  /** With full access: the connections the viewer may read through, to switch to. */
  choices: KolaybiSource[];
  intervalMinutes: number;
  enabled: boolean;
  running: boolean;
  lastRunAt: string | null;
  lastCount: number | null;
  lastError: KolaybiSyncError | null;
  lastErrorDetail: string | null;
  canManage: boolean;
};

type ConnectionLike = { status: string; tools: { name: string }[]; chatTools: string[] };

/** Whether a person may read the books through a connection, given their role. */
export function kolaybiAccess(row: ConnectionLike, role: WorkspaceRole): boolean {
  if (row.status !== "ready" || !KOLAYBI_TOOLS.every((tool) => row.tools.some((t) => t.name === tool))) return false;
  // Owners manage the connection; members read through it only what an owner lets their AI chat read.
  return role === "owner" || (contentRole(role) === "member" && KOLAYBI_TOOLS.every((tool) => row.chatTools.includes(tool)));
}

// ------------------------------------------------------------------------------- records

export type KolaybiRecord = {
  key: string;
  title: string;
  /** By field; relations are in `links`. Null clears one. */
  values: Record<string, string | number | boolean | null>;
  /** The key of the record each relation field links to; null for none. */
  links: Record<string, string | null>;
};

type Item = Record<string, unknown>;
const text = (value: unknown, max = 2000): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);
const idOf = (value: unknown): string | null => (typeof value === "number" && Number.isSafeInteger(value) ? String(value) : text(value, 64));
const number = (value: unknown): number | null => {
  const n = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
/** The day of a date or a time as KolayBi writes them ("2026-12-23", "2026-12-23 14:05:00"). */
const day = (value: unknown): string | null => (typeof value === "string" ? (/^\d{4}-\d{2}-\d{2}(?=$|[T ])/.exec(value.trim())?.[0] ?? null) : null);
const link = (value: unknown): string | null => {
  const url = text(value);
  return url?.startsWith("https://") ? url : null;
};
/** A code in words: its `_label` where KolayBi gives one. */
const label = (item: Item, name: string) => text(item[`${name}_label`], 100) ?? text(item[name], 100);
const currency = (item: Item) => text(item.currency, 10)?.toUpperCase() ?? null;

/** A balance as a number: what is owed to the company above zero, what it owes below, whatever sign KolayBi gives. */
function balanceOf(item: Item): number | null {
  const balance = number(item.balance);
  if (balance === null) return null;
  if (item.balance_direction === "receivable") return Math.abs(balance);
  return item.balance_direction === "payable" && balance !== 0 ? -Math.abs(balance) : balance;
}

/** What is still to be paid of an invoice: nothing once it isn't open at KolayBi (paid, cancelled, free of charge…). */
function remainingOf(item: Item): number | null {
  const status = text(item.payment_status);
  return status && status !== "unpaid" && status !== "partially_paid" ? 0 : number(item.total_remaining);
}

/** The id a list's item goes by: an account's movements have one of the transaction. */
export const kolaybiId = (item: unknown): string | null => (item && typeof item === "object" ? (idOf((item as Item).id) ?? idOf((item as Item).transaction_id)) : null);

/** A movement of no money: the opening line of an account opened empty, which is no payment. */
export const movesNothing = (item: unknown) => Boolean(item && typeof item === "object" && (item as Item).inflow === 0 && (item as Item).outflow === 0);

/**
 * A record of a list as a row; null for one without an id. `vault` is the account a movement was
 * listed under.
 */
export function kolaybiRecord(table: KolaybiTable, item: unknown, vault?: string): KolaybiRecord | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const it = item as Item;
  const key = kolaybiId(it);
  if (!key) return null;
  const common = { link: link(it.url), key, gone: false };
  switch (table) {
    case "associates":
      return {
        key,
        title: text(it.full_name) ?? text(it.code) ?? key,
        values: { kind: label(it, "associate_type"), balance: balanceOf(it), side: label(it, "balance_direction"), city: text(it.city), code: text(it.code), status: label(it, "status"), ...common },
        links: {},
      };
    case "products":
      return {
        key,
        title: text(it.name) ?? text(it.code) ?? key,
        values: {
          kind: label(it, "product_type"),
          price: number(it.sale_price),
          currency: currency(it),
          vat: number(it.vat_rate),
          stock: number(it.total_stock_quantity),
          unit: label(it, "unit"),
          code: text(it.code),
          barcode: text(it.barcode),
          status: label(it, "status"),
          ...common,
        },
        links: {},
      };
    case "vaults":
      return { key, title: text(it.name) ?? key, values: { kind: label(it, "vault_type"), balance: number(it.balance), currency: currency(it), ...common }, links: {} };
    case "documents": {
      const kind = label(it, "commercial_doc_type");
      return {
        key,
        title: text(it.serial_no) ?? ([kind, text(it.associate_name)].filter(Boolean).join(" · ") || key),
        values: {
          kind,
          date: day(it.issue_date),
          due: day(it.due_date),
          total: number(it.grand_total),
          paid: number(it.total_paid),
          remaining: remainingOf(it),
          currency: currency(it),
          status: label(it, "payment_status"),
          ...common,
        },
        links: { associate: idOf(it.associate_id) },
      };
    }
    case "movements": {
      const kind = label(it, "transaction_type");
      const description = text(it.description);
      const [inflow, outflow] = [number(it.inflow), number(it.outflow)];
      // A transfer between two accounts is listed under both.
      const movement = vault ? `${vault}-${key}` : key;
      return {
        key: movement,
        title: text(it.associate_name) ?? description?.slice(0, 200) ?? kind ?? key,
        values: {
          date: day(it.issue_date),
          side: inflow ? MOVEMENT_SIDES.in : outflow ? MOVEMENT_SIDES.out : null,
          amount: inflow || outflow,
          currency: currency(it),
          kind,
          description,
          ...common,
          key: movement,
        },
        links: { associate: idOf(it.associate_id), vault: vault ?? null },
      };
    }
  }
}

/** A list's answer: its records, how many there are in all, and whether this page was cut short. */
export function kolaybiPage(json: Record<string, unknown> | null): { items: unknown[]; total: number; truncated: boolean } | null {
  if (!json || !Array.isArray(json.items)) return null;
  const total = number(json.total);
  return total === null ? null : { items: json.items, total, truncated: json.truncated === true };
}

/** Whether a run reads the whole list, or only what may have changed since. */
export const readsWhole = (query: Pick<KolaybiQuery, "wholeAt" | "wholeCount">, now: number) =>
  !query.wholeAt || (query.wholeCount ?? 0) <= KOLAYBI_ALWAYS_WHOLE || now - Date.parse(query.wholeAt) >= KOLAYBI_WHOLE_EVERY_MS;

/** The first day a run that isn't whole reads. */
export const recentFrom = (now: number) => new Date(now - KOLAYBI_RECENT_DAYS * 86_400_000).toISOString().slice(0, 10);
