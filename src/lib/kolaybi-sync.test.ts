import { describe, expect, it } from "vitest";
import { KOLAYBI_FIELDS, KOLAYBI_TABLES, KOLAYBI_TOOLS, kolaybiAccess, kolaybiPage, kolaybiRecord, movesNothing, readsWhole, recentFrom } from "./kolaybi-sync";

// As KolayBi's MCP server answers (its sample company's records).
const ASSOCIATE = {
  id: 20937541,
  full_name: "Örnek Cari Ad Örnek Cari Soyad",
  code: "CAR000001",
  associate_type: "customer",
  associate_type_label: "Müşteri",
  identity_no: "•••••••8901",
  city: "İstanbul",
  status: "active",
  status_label: "Aktif",
  balance: 1,
  balance_direction: "receivable",
  balance_direction_label: "Cari size borçlu",
  url: "https://ofis.kolaybi.com/associate/trader/20937541",
};
const INVOICE = {
  id: 45102413,
  commercial_doc_type: "sale_invoice",
  commercial_doc_type_label: "Satış Faturası",
  issue_date: "2026-12-23",
  associate_id: 20937541,
  associate_name: "Örnek Cari",
  currency: "try",
  grand_total: 1,
  payment_status: "unpaid",
  payment_status_label: "Ödenmedi",
  total_paid: 0,
  total_remaining: 1,
  url: "https://ofis.kolaybi.com/commercial_doc/sale_invoice/45102413",
};

describe("kolaybiRecord", () => {
  it("reads a customer, in KolayBi's words and without the masked tax number", () => {
    const record = kolaybiRecord("associates", ASSOCIATE)!;
    expect(record).toMatchObject({ key: "20937541", title: "Örnek Cari Ad Örnek Cari Soyad" });
    expect(record.values).toMatchObject({ kind: "Müşteri", balance: 1, side: "Cari size borçlu", city: "İstanbul", status: "Aktif", gone: false });
    expect(JSON.stringify(record)).not.toContain("8901");
  });

  it("takes a balance's sign from its direction, not from the number", () => {
    const owed = (balance: number) => kolaybiRecord("associates", { ...ASSOCIATE, balance, balance_direction: "payable" })!.values.balance;
    expect(owed(250)).toBe(-250);
    expect(owed(-250)).toBe(-250);
    expect(Object.is(owed(0), 0)).toBe(true);
    expect(kolaybiRecord("associates", { ...ASSOCIATE, balance: -9 })!.values.balance).toBe(9);
  });

  it("reads an invoice, named by its number, else by its kind and customer", () => {
    const record = kolaybiRecord("documents", INVOICE)!;
    expect(record.title).toBe("Satış Faturası · Örnek Cari");
    expect(record.values).toMatchObject({ date: "2026-12-23", due: null, total: 1, paid: 0, remaining: 1, currency: "TRY", status: "Ödenmedi" });
    expect(record.links).toEqual({ associate: "20937541" });
    expect(kolaybiRecord("documents", { ...INVOICE, serial_no: "ABC2026000000001", due_date: "2027-01-22 00:00:00" })).toMatchObject({
      title: "ABC2026000000001",
      values: { due: "2027-01-22" },
    });
  });

  it("owes nothing on an invoice that isn't open, whatever is said to remain", () => {
    expect(kolaybiRecord("documents", { ...INVOICE, payment_status: "cancelled" })!.values.remaining).toBe(0);
    expect(kolaybiRecord("documents", { ...INVOICE, payment_status: "partially_paid", total_remaining: 0.4 })!.values.remaining).toBe(0.4);
  });

  it("reads money in and out of an account, linked to the account it was listed under", () => {
    const movement = { transaction_id: 7, issue_date: "2026-12-24", transaction_type: "proceed", transaction_type_label: "Tahsilat", currency: "try", inflow: 100, outflow: 0, is_fee: false, associate_id: 5, associate_name: "Ada" };
    expect(kolaybiRecord("movements", movement, "260316")).toMatchObject({
      key: "260316-7",
      title: "Ada",
      values: { key: "260316-7", date: "2026-12-24", amount: 100, side: "Giriş", kind: "Tahsilat" },
      links: { associate: "5", vault: "260316" },
    });
    expect(kolaybiRecord("movements", { ...movement, inflow: 0, outflow: 40 }, "1")!.values).toMatchObject({ amount: 40, side: "Çıkış" });
  });

  it("knows the opening line of an account opened empty", () => {
    // As KolayBi's MCP server answers for a new account.
    const opening = { transaction_id: 68956464, issue_date: "2026-12-23", transaction_type: "initial", transaction_type_label: "Açılış", currency: "try", inflow: 0, outflow: 0, is_fee: false };
    expect(movesNothing(opening)).toBe(true);
    expect(movesNothing({ ...opening, inflow: 50 })).toBe(false);
    expect(movesNothing({ transaction_id: 1, amount: 5 })).toBe(false);
  });

  it("gives every field of its table a value or a link, and leaves out a record without an id", () => {
    for (const table of KOLAYBI_TABLES) {
      const record = kolaybiRecord(table, { id: 1 })!;
      expect([...Object.keys(record.values), ...Object.keys(record.links)].sort()).toEqual(Object.keys(KOLAYBI_FIELDS[table]).sort());
      expect(kolaybiRecord(table, { name: "?" })).toBeNull();
    }
  });

  it("keeps only https links", () => {
    expect(kolaybiRecord("vaults", { id: 1, name: "Kasa", url: "javascript:alert(1)" })!.values.link).toBeNull();
  });
});

describe("kolaybiPage", () => {
  it("reads a list's answer, and refuses one that isn't a list", () => {
    expect(kolaybiPage({ items: [1], total: 3, truncated: true })).toEqual({ items: [1], total: 3, truncated: true });
    expect(kolaybiPage({ items: [], total: 0 })).toEqual({ items: [], total: 0, truncated: false });
    expect(kolaybiPage({ items: [] })).toBeNull();
    expect(kolaybiPage(null)).toBeNull();
  });
});

describe("readsWhole", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  it("reads a short list whole each time, a long one once a day", () => {
    expect(readsWhole({}, now)).toBe(true);
    expect(readsWhole({ wholeAt: "2026-12-24T11:45:00Z", wholeCount: 1000 }, now)).toBe(true);
    expect(readsWhole({ wholeAt: "2026-12-24T11:45:00Z", wholeCount: 1001 }, now)).toBe(false);
    expect(readsWhole({ wholeAt: "2026-12-23T12:00:00Z", wholeCount: 1001 }, now)).toBe(true);
    expect(recentFrom(now)).toBe("2026-11-09");
  });
});

describe("kolaybiAccess", () => {
  const row = { status: "ready", tools: KOLAYBI_TOOLS.map((name) => ({ name })), chatTools: [] as string[] };
  it("is an owner's, a member's once every tool is allowed in the chat, never a guest's", () => {
    expect(kolaybiAccess(row, "owner")).toBe(true);
    expect(kolaybiAccess(row, "member")).toBe(false);
    expect(kolaybiAccess({ ...row, chatTools: KOLAYBI_TOOLS.slice(1) }, "member")).toBe(false);
    expect(kolaybiAccess({ ...row, chatTools: [...KOLAYBI_TOOLS] }, "member")).toBe(true);
    expect(kolaybiAccess({ ...row, chatTools: [...KOLAYBI_TOOLS] }, "guest")).toBe(false);
  });
  it("needs KolayBi's MCP server: its REST API as a connection has other tools", () => {
    expect(kolaybiAccess({ ...row, tools: [{ name: "list_associates" }, { name: "list_invoices" }] }, "owner")).toBe(false);
    expect(kolaybiAccess({ ...row, status: "needsAuth" }, "owner")).toBe(false);
  });
});
