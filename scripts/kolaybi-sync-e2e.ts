/**
 * End-to-end check of KolayBi syncs, with a fake KolayBi MCP server (started here, answering its
 * list tools page by page as KolayBi's does, with cut-short pages, refusals and spent limits)
 * behind a real connection row, so the calls go through the connection client: who may sync
 * through a connection (owners; members only once an owner allowed the AI chat every tool it reads
 * with; guests never; never through a connection with other tools), setting one up (refusals
 * first; five databases on a private page, linked both ways, no masked tax numbers), runs writing
 * changes over and leaving the rest alone, an invoice moving to another customer, records gone
 * from KolayBi ticked only by a whole list and unticked when they return, a long list read in part
 * with the invoices paid meanwhile looked up, failures and which of them pause, another company's
 * key refused, the group's interval, the order of due runs, and stopping one.
 * Creates its own users and workspaces and deletes them afterwards.
 *
 *   pnpm tsx scripts/kolaybi-sync-e2e.ts
 *
 * Env: DATABASE_URL and BETTER_AUTH_SECRET (read from .env when present). Migrations must be
 * applied, and no server may run on the same database (its worker would take the due syncs).
 */
export {};

try {
  process.loadEnvFile();
} catch {}

const { createServer } = await import("node:http");

const FAKE_PORT = 30_000 + Math.floor(Math.random() * 20_000);
process.env.CONNECTOR_ALLOWED_HOSTS = `localhost:${FAKE_PORT}`;

// Imported after .env is loaded: the database client reads DATABASE_URL when it is created.
const { and, eq, inArray, sql } = await import("drizzle-orm");
const z = await import("zod");
const { McpServer, createMcpHandler } = await import("@modelcontextprotocol/server");
const { db } = await import("@/db");
const { auditEvent, connection, databaseSync, databaseView, page, user, workspace, workspaceMember } = await import("@/db/schema");
const { KOLAYBI_TITLES, KOLAYBI_TOOLS } = await import("@/lib/kolaybi-sync");
type KolaybiTable = import("@/lib/kolaybi-sync").KolaybiTable;
type KolaybiQuery = import("@/lib/kolaybi-sync").KolaybiQuery;
const { registerCollab } = await import("@/server/collab/bridge");
const { createCollab } = await import("@/server/collab/service");
const { addProperty, getProperties } = await import("@/server/databases");
const { dropClient } = await import("@/server/connections/client");
const { JiraError } = await import("@/server/jira-sync/client");
const { runDueSyncs } = await import("@/server/jira-sync/run");
const { createKolaybiSync, getKolaybiSync, kolaybiSources, stopKolaybiSync, syncKolaybiNow, updateKolaybiSync } = await import("@/server/kolaybi-sync/manage");

const RUN = `kolaybi-e2e-${Date.now().toString(36)}`;
const { hocuspocus, service } = createCollab();
registerCollab(service);

let passed = 0;
function check(condition: unknown, label: string, detail?: unknown): asserts condition {
  if (!condition) {
    console.error(`FAIL  ${label}`);
    if (detail !== undefined) console.error(JSON.stringify(detail, null, 2));
    throw new Error(`Check failed: ${label}`);
  }
  passed++;
  console.log(`ok    ${label}`);
}

async function failure(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (error) {
    if (error instanceof JiraError) return error.code;
    if (error instanceof Error && error.constructor.name === "AccessError") return "access";
    throw error;
  }
}

// ------------------------------------------------------------------------------- the fake books

type Item = Record<string, unknown> & { id: number };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const associate = (id: number, name: string, balance = 0): Item => ({
  id,
  full_name: name,
  code: `CAR${id}`,
  associate_type: "customer",
  associate_type_label: "Müşteri",
  identity_no: "•••••••8901",
  city: "İstanbul",
  status: "active",
  status_label: "Aktif",
  balance: Math.abs(balance),
  balance_direction: balance < 0 ? "payable" : "receivable",
  balance_direction_label: balance < 0 ? "Cariye borçluyuz" : "Cari size borçlu",
  url: `https://ofis.kolaybi.com/associate/trader/${id}`,
});
const LABELS: Record<string, string> = { sale_invoice: "Satış Faturası", purchase_invoice: "Alış Faturası", sale_return_invoice: "Satış İade Faturası", employee_salary: "Maaş" };
const document = (id: number, type: string, associateId: number, total: number, paid: number, issued = -3): Item => ({
  id,
  commercial_doc_type: type,
  commercial_doc_type_label: LABELS[type],
  serial_no: `EFT${id}`,
  issue_date: day(issued),
  due_date: day(issued + 30),
  associate_id: associateId,
  associate_name: `Cari ${associateId}`,
  currency: "try",
  grand_total: total,
  payment_status: paid >= total ? "paid" : paid ? "partially_paid" : "unpaid",
  payment_status_label: paid >= total ? "Ödendi" : paid ? "Kısmen ödendi" : "Ödenmedi",
  total_paid: paid,
  total_remaining: total - paid,
  url: `https://ofis.kolaybi.com/commercial_doc/${type}/${id}`,
});
const books = {
  company: 77,
  // Past one page.
  associates: Array.from({ length: 60 }, (_, i) => associate(100 + i, `Cari ${100 + i}`, i === 0 ? 700 : i === 1 ? -250 : 0)),
  products: [{ id: 1, name: "Evaporatör", code: "EV1", product_type: "product", product_type_label: "Ürün", sale_price: 1250.5, currency: "eur", vat_rate: 20, unit: "piece", unit_label: "Adet", status: "active", status_label: "Aktif", total_stock_quantity: 4 }] as Item[],
  vaults: [
    { id: 1, name: "Ana Kasa", vault_type: "safe_deposit", vault_type_label: "Kasa", currency: "try", balance: 300 },
    { id: 2, name: "Banka", vault_type: "bank_account", vault_type_label: "Banka hesabı", currency: "try", balance: 0 },
  ] as Item[],
  documents: [document(1, "sale_invoice", 100, 1000, 300), document(2, "purchase_invoice", 101, 250, 0), document(3, "sale_return_invoice", 100, 50, 50), document(4, "employee_salary", 102, 9, 0)],
  // As the real server answers: ids of transactions, two amounts, and an account's opening line.
  movements: {
    1: [
      { transaction_id: 11, issue_date: day(-1), transaction_type: "proceed", transaction_type_label: "Tahsilat", currency: "try", inflow: 300, outflow: 0, is_fee: false, associate_id: 100, associate_name: "Cari 100", description: "Tahsilat" },
      { transaction_id: 12, issue_date: day(-1), transaction_type: "transfer", transaction_type_label: "Transfer", currency: "try", inflow: 0, outflow: 40, is_fee: false, description: "Bankaya aktarım" },
      { transaction_id: 10, issue_date: day(-9), transaction_type: "initial", transaction_type_label: "Açılış", currency: "try", inflow: 0, outflow: 0, is_fee: false },
    ],
    2: [{ transaction_id: 12, issue_date: day(-1), transaction_type: "transfer", transaction_type_label: "Transfer", currency: "try", inflow: 40, outflow: 0, is_fee: false, description: "Bankaya aktarım" }],
  } as Record<number, Record<string, unknown>[]>,
};

const calls: { tool: string; args: Record<string, unknown> }[] = [];
/** What the next calls answer instead, by tool. */
const trouble: { refuse?: string; status?: number; missing?: number; cutAbove?: number } = {};

type Answer = { content: { type: "text"; text: string }[]; isError?: boolean };
const answer = (body: unknown): Answer => ({ content: [{ type: "text", text: JSON.stringify(body) }] });
function paged(tool: string, all: Record<string, unknown>[], args: { page?: number; per_page?: number }): Answer {
  if (trouble.refuse) return { content: [{ type: "text", text: trouble.refuse }], isError: true };
  const size = args.per_page ?? 20;
  const at = ((args.page ?? 1) - 1) * size;
  const rows = all.slice(at, at + size);
  const cut = tool === "list_associates" && trouble.cutAbove !== undefined && rows.length > trouble.cutAbove;
  return answer({ items: cut ? rows.slice(0, trouble.cutAbove) : rows, total: all.length + (trouble.missing ?? 0), page: args.page ?? 1, per_page: size, ...(cut ? { truncated: true } : {}) });
}

const paging = { page: z.number().int().min(1).optional(), per_page: z.number().int().min(1).max(50).optional() };
const range = { from: z.string().optional(), to: z.string().optional() };
const fake = createMcpHandler(() => {
  const server = new McpServer({ name: "fake-kolaybi", version: "1.0.0" });
  type Args = { page?: number; per_page?: number; from?: string; commercial_doc_type?: string; payment_status?: string; commercial_doc_id?: number; vault_id?: number };
  const read = (name: string, shape: Parameters<typeof z.object>[0], work: (args: Args) => Answer) =>
    server.registerTool(name, { description: name, inputSchema: z.object(shape).strict() }, (args: unknown) => {
      calls.push({ tool: name, args: args as Record<string, unknown> });
      return work(args as Args);
    });
  read("get_account_info", {}, () => answer({ company_id: books.company, company_name: "Deneme A.Ş.", can_write: true }));
  read("list_associates", paging, (args) => paged("list_associates", books.associates, args));
  read("list_products", paging, (args) => paged("list_products", books.products, args));
  read("list_vaults", paging, (args) => paged("list_vaults", books.vaults, args));
  read("list_commercial_docs", { ...paging, ...range, commercial_doc_type: z.string().optional(), payment_status: z.string().optional() }, (args) =>
    paged(
      "list_commercial_docs",
      books.documents.filter(
        (d) =>
          (!args.commercial_doc_type || d.commercial_doc_type === args.commercial_doc_type) &&
          (!args.from || String(d.issue_date) >= args.from) &&
          (args.payment_status !== "open" || d.payment_status !== "paid"),
      ),
      args,
    ),
  );
  read("get_commercial_doc", { commercial_doc_id: z.number() }, (args) => {
    const found = books.documents.find((d) => d.id === args.commercial_doc_id);
    if (args.commercial_doc_id === 6) return answer({ id: 6, note: "not what was expected" });
    return found ? answer(found) : { content: [{ type: "text", text: "512 numaralı belge için yetkiniz yok." }], isError: true };
  });
  read("list_vault_transactions", { ...paging, ...range, vault_id: z.number() }, (args) =>
    paged("list_vault_transactions", (books.movements[args.vault_id!] ?? []).filter((m) => !args.from || String(m.issue_date) >= args.from), args),
  );
  return server;
});

const http = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (trouble.status) {
    res.writeHead(trouble.status, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "refused" }));
  }
  const request = new Request(`http://localhost:${FAKE_PORT}${req.url}`, {
    method: req.method,
    headers: Object.entries(req.headers).flatMap(([k, v]) => (typeof v === "string" ? [[k, v] as [string, string]] : [])),
    body: req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks),
  });
  const response = await fake.fetch(request);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
});
await new Promise<void>((resolve) => http.listen(FAKE_PORT, "::", resolve));

// ------------------------------------------------------------------------------- the checks

const ids = { owner: `${RUN}-owner`, member: `${RUN}-member`, guest: `${RUN}-guest` };
const workspaceId = `${RUN}-ws`;
const otherWorkspace = `${RUN}-ws2`;
const tool = (name: string) => ({ name, title: null, description: name, inputSchema: { type: "object" }, hinted: "read" as const, kind: "read" as const });
const connectionRow = (values: { id: string; workspaceId: string; tools?: ReturnType<typeof tool>[] }) => ({
  name: `KolayBi ${values.id.slice(-6)}`,
  slug: values.id.slice(-20).replace(/[^a-z0-9]/gi, "").toLowerCase(),
  url: `http://localhost:${FAKE_PORT}/mcp`,
  authType: "none" as const,
  status: "ready" as const,
  tools: KOLAYBI_TOOLS.map(tool),
  chatTools: [] as string[],
  eventSecret: "unused",
  ...values,
});

try {
  await db.insert(user).values(Object.values(ids).map((u) => ({ id: u, name: u, email: `${u}@example.test` })));
  await db.insert(workspace).values([
    { id: workspaceId, name: RUN },
    { id: otherWorkspace, name: `${RUN}-2` },
  ]);
  await db.insert(workspaceMember).values([
    { workspaceId, userId: ids.owner, role: "owner" },
    { workspaceId, userId: ids.member, role: "member" },
    { workspaceId, userId: ids.guest, role: "guest" },
    { workspaceId: otherWorkspace, userId: ids.owner, role: "owner" },
  ]);
  const conn = `${RUN}-books`;
  const elsewhere = `${RUN}-elsewhere`;
  await db.insert(connection).values([
    connectionRow({ id: conn, workspaceId }),
    connectionRow({ id: `${RUN}-restapi`, workspaceId, tools: ["list_associates", "list_products", "list_vaults", "list_invoices"].map(tool) }),
    connectionRow({ id: elsewhere, workspaceId: otherWorkspace }),
  ]);
  const owner = { userId: ids.owner };
  const names = async (who: string) => (await kolaybiSources(who, workspaceId)).map((s) => s.id).join();

  // Who may sync through a connection
  check((await names(ids.owner)) === conn, "owners may sync through KolayBi's MCP connection, and only that one");
  check((await names(ids.member)) === "", "members may not while an owner hasn't allowed the chat its tools");
  await db.update(connection).set({ chatTools: KOLAYBI_TOOLS.slice(1) }).where(eq(connection.id, conn));
  check((await names(ids.member)) === "", "…nor while one of them is missing");
  await db.update(connection).set({ chatTools: [...KOLAYBI_TOOLS] }).where(eq(connection.id, conn));
  check((await names(ids.member)) === conn && (await names(ids.guest)) === "", "…and may once all are; guests never");

  // Refusals before anything is made
  const setup = { workspaceId, parentId: null, connectionId: conn, intervalMinutes: 0 };
  check((await failure(() => createKolaybiSync(owner, { ...setup, connectionId: elsewhere }))) === "forbidden", "another workspace's connection can't be used");
  check((await failure(() => createKolaybiSync(owner, { ...setup, intervalMinutes: 7 }))) === "invalidInput", "an interval that isn't offered is refused");
  check((await failure(() => createKolaybiSync({ userId: ids.guest }, setup))) !== null, "a guest can't set one up");
  const pagesNow = async () => (await db.select({ id: page.id }).from(page).where(eq(page.workspaceId, workspaceId))).length;
  check((await pagesNow()) === 0, "a refusal leaves nothing behind");

  // Setting one up
  trouble.cutAbove = 30;
  calls.length = 0;
  const result = await createKolaybiSync(owner, setup);
  delete trouble.cutAbove;
  const [home, ...databases] = result.pages;
  check(home.title === "KolayBi" && databases.map((d) => d.title).join() === Object.values(KOLAYBI_TITLES).join(), "a page with the five databases is made", result.pages);
  const listed = JSON.stringify((await service.readBlocks(home.id)).blocks);
  check(databases.every((d) => listed.includes(d.id)), "…and the page links to each of them", listed);
  const at = Object.fromEntries(Object.keys(KOLAYBI_TITLES).map((table, i) => [table, databases[i].id])) as Record<KolaybiTable, string>;
  const mapping = async (table: KolaybiTable) => (await db.select().from(databaseSync).where(eq(databaseSync.databaseId, at[table])))[0].mapping as Record<string, string>;
  const rowsOf = async (table: KolaybiTable) => {
    const map = await mapping(table);
    const rows = await db.select().from(page).where(and(eq(page.parentId, at[table]), eq(page.isTemplate, false)));
    return new Map(rows.map((r) => [String(r.properties[map.key]), { id: r.id, title: r.title, updatedAt: r.updatedAt.getTime(), archivedAt: r.archivedAt, properties: r.properties, value: (field: string) => r.properties[map[field]] }]));
  };
  /** The name of the option a select field of a row holds. */
  const optionOf = async (table: KolaybiTable, key: string, field: string) => {
    const prop = (await getProperties(at[table])).find((p) => p.id === maps[table][field]);
    return prop?.options.options?.find((o) => o.id === rowsCache[table].get(key)?.value(field))?.name;
  };
  const maps = Object.fromEntries(await Promise.all((Object.keys(at) as KolaybiTable[]).map(async (t) => [t, await mapping(t)]))) as Record<KolaybiTable, Record<string, string>>;
  const rowsCache = {} as Record<KolaybiTable, Awaited<ReturnType<typeof rowsOf>>>;
  const load = async () => {
    for (const table of Object.keys(at) as KolaybiTable[]) rowsCache[table] = await rowsOf(table);
    return rowsCache;
  };
  let rows = await load();
  check(result.created.rows === 60 + 1 + 2 + 3 + 3 && rows.associates.size === 60, "every record becomes a row, a list of several pages and pages cut short included", { rows: result.created.rows, associates: rows.associates.size });
  check(
    calls.filter((c) => c.tool === "list_commercial_docs").every((c) => /invoice$/.test(String(c.args.commercial_doc_type))) && !rows.documents.has("4"),
    "only invoices and returns are asked for, not salaries",
  );
  const [homeRow] = await db.select().from(page).where(eq(page.id, home.id));
  check(homeRow.teamspaceId === null && (await failure(() => getKolaybiSync(ids.member, at.documents))) === "access", "the books are private to who set them up");
  check(!JSON.stringify([...rows.associates.values()]).includes("8901"), "masked tax numbers aren't kept");
  check(rows.associates.get("100")!.value("balance") === 700 && rows.associates.get("101")!.value("balance") === -250, "a balance owed by the company is below zero");
  const invoice = rows.documents.get("1")!;
  check(
    invoice.title === "EFT1" && invoice.value("total") === 1000 && invoice.value("paid") === 300 && invoice.value("remaining") === 700 && invoice.value("due") === day(27) && (await optionOf("documents", "1", "status")) === "Kısmen ödendi",
    "an invoice comes with its number, sums, due date and state",
    invoice,
  );
  const paired = async (table: "associates" | "vaults", to: KolaybiTable) => (await getProperties(at[table])).find((p) => p.type === "relation" && p.options.relation?.databaseId === at[to])!.id;
  const invoicesOf = await paired("associates", "documents");
  const paymentsOf = await paired("associates", "movements");
  const inVault = await paired("vaults", "movements");
  const list = (value: unknown) => [...((value as string[] | undefined) ?? [])].sort().join();
  const rowIds = (table: KolaybiTable, ...keys: string[]) => list(keys.map((k) => rows[table].get(k)!.id));
  check(
    list(invoice.value("associate")) === rowIds("associates", "100") && list(rows.associates.get("100")!.properties[invoicesOf]) === rowIds("documents", "1", "3"),
    "invoices link to their customer, and the customer lists its invoices",
    rows.associates.get("100"),
  );
  check(
    rows.movements.size === 3 && list(rows.vaults.get("1")!.properties[inVault]) === rowIds("movements", "1-11", "1-12") && list(rows.associates.get("100")!.properties[paymentsOf]) === rowIds("movements", "1-11"),
    "money in and out links to its account and customer; a transfer is a row in both accounts",
    [...rows.movements.keys()],
  );
  check((await optionOf("movements", "1-11", "side")) === "Giriş" && (await optionOf("movements", "1-12", "side")) === "Çıkış" && rows.movements.get("1-12")!.value("amount") === 40, "…each with its amount and which way it went");
  const views = await db.select({ name: databaseView.name }).from(databaseView).where(eq(databaseView.databaseId, at.documents));
  check(views.some((v) => v.name === "Ödenmemiş"), "a view of the unpaid invoices is made");
  const audited = await db.select({ details: auditEvent.details, actorId: auditEvent.actorUserId }).from(auditEvent).where(and(eq(auditEvent.workspaceId, workspaceId), eq(auditEvent.action, "connection.tool_called")));
  check(audited.length >= 10 && audited.every((a) => (a.details as { via?: string }).via === "sync" && a.actorId === ids.owner), "each list read is in the audit log", audited.length);

  // A run: only what changed is written, and what the person added stays.
  const note = (await addProperty(ids.owner, at.documents, { name: "Notum", type: "text" })).id;
  await db.execute(sql`update page set properties = properties || ${JSON.stringify({ [note]: "aranacak" })}::jsonb where id = ${invoice.id}`);
  rows = await load();
  const old = { documents: new Map(rows.documents), associates: new Map(rows.associates) };
  Object.assign(books.documents[0], document(1, "sale_invoice", 101, 1000, 1000));
  books.documents.splice(1, 1); // the purchase is deleted at KolayBi
  const now = await syncKolaybiNow(ids.owner, at.documents);
  rows = await load();
  const moved = rows.documents.get("1")!;
  check(now.lastError === null && now.lastCount === 2 && moved.value("remaining") === 0 && (await optionOf("documents", "1", "status")) === "Ödendi" && moved.properties[note] === "aranacak", "a payment comes over, and the person's own property stays", now);
  check(
    list(moved.value("associate")) === rowIds("associates", "101") && list(rows.associates.get("100")!.properties[invoicesOf]) === rowIds("documents", "3") && list(rows.associates.get("101")!.properties[invoicesOf]) === rowIds("documents", "1", "2"),
    "an invoice moved to another customer moves on both sides",
  );
  check(rows.documents.get("2")!.value("gone") === true && rows.documents.get("2")!.archivedAt === null && rows.documents.get("2")!.title === "EFT2", "an invoice deleted at KolayBi is ticked, not deleted");
  check(rows.documents.get("3")!.updatedAt === old.documents.get("3")!.updatedAt && rows.associates.get("150")!.updatedAt === old.associates.get("150")!.updatedAt, "rows that didn't change aren't written");

  books.documents.push(document(2, "purchase_invoice", 101, 250, 0));
  await syncKolaybiNow(ids.owner, at.documents);
  rows = await load();
  check(rows.documents.get("2")!.value("gone") !== true, "…and unticked when it is there again", rows.documents.get("2"));

  // A list that doesn't add up says nothing about what is gone.
  const [lost] = books.associates.splice(5, 1);
  trouble.missing = 1;
  await syncKolaybiNow(ids.owner, at.associates);
  check((await rowsOf("associates")).get(String(lost.id))!.value("gone") !== true, "a list with fewer records than KolayBi counts ticks nothing");
  delete trouble.missing;
  await syncKolaybiNow(ids.owner, at.associates);
  check((await rowsOf("associates")).get(String(lost.id))!.value("gone") === true, "…a whole one does");

  // Rows in the trash stay there.
  await db.update(page).set({ archivedAt: new Date() }).where(eq(page.id, rows.documents.get("3")!.id));
  await syncKolaybiNow(ids.owner, at.documents);
  const trashed = await db.select({ id: page.id, archivedAt: page.archivedAt }).from(page).where(and(eq(page.parentId, at.documents), eq(sql`${page.properties} ->> ${maps.documents.key}`, "3")));
  check(trashed.length === 1 && trashed[0].archivedAt !== null, "a row in the trash isn't made again", trashed);

  // A long list: in between whole reads, only the recent, the open, and the ones paid meanwhile.
  Object.assign(books.documents.find((d) => d.id === 2)!, document(2, "purchase_invoice", 101, 250, 0, -200));
  books.documents.push(document(5, "sale_invoice", 102, 80, 0, -300), document(6, "sale_invoice", 102, 90, 0, -300));
  await syncKolaybiNow(ids.owner, at.documents);
  await db.execute(sql`update database_sync set query = query || '{"wholeCount": 5000}'::jsonb where database_id = ${at.documents}`);
  Object.assign(books.documents.find((d) => d.id === 2)!, document(2, "purchase_invoice", 101, 250, 250, -200));
  books.documents = books.documents.filter((d) => d.id !== 5 && d.id !== 6);
  books.documents.push(document(7, "sale_invoice", 103, 10, 0));
  calls.length = 0;
  const partial = await syncKolaybiNow(ids.owner, at.documents);
  rows = await load();
  const docCalls = calls.filter((c) => c.tool === "list_commercial_docs");
  check(docCalls.length === 8 && docCalls.every((c) => c.args.from || c.args.payment_status === "open"), "a long list is read in part: the last weeks and what is open", docCalls);
  check(rows.documents.has("7") && rows.documents.get("2")!.value("remaining") === 0, "…new invoices come, and an old one paid meanwhile is looked up");
  check(partial.lastError === null && calls.filter((c) => c.tool === "get_commercial_doc").map((c) => c.args.commercial_doc_id).sort().join() === "2,5,6" && rows.documents.get("6")!.value("total") === 90, "…one refused or answered otherwise neither fails the run nor blanks its row", calls);
  check(rows.documents.get("5")!.value("gone") !== true && rows.documents.get("6")!.value("gone") !== true, "…and nothing is ticked as gone");
  await db.execute(sql`update database_sync set query = query || ${JSON.stringify({ wholeAt: new Date(Date.now() - 86_400_000).toISOString() })}::jsonb where database_id = ${at.documents}`);
  await syncKolaybiNow(ids.owner, at.documents);
  rows = await load();
  check(rows.documents.get("5")!.value("gone") === true && rows.documents.get("6")!.value("gone") === true, "a day later the whole list is read again and says so");

  // Failures
  const failing = async () => (await syncKolaybiNow(ids.owner, at.products)).lastError;
  trouble.refuse = "429: Çok fazla istek, daha sonra deneyin.";
  check((await failing()) === "unreachable", "a spent limit is for the next run");
  trouble.refuse = "Bu işlem için yetkiniz yok.";
  check((await failing()) === "forbidden", "what KolayBi's user may not see is said so");
  trouble.refuse = "Beklenmeyen süzgeç.";
  check((await failing()) === "badQuery" && (await getKolaybiSync(ids.owner, at.products))!.lastErrorDetail === "Beklenmeyen süzgeç.", "another refusal comes with KolayBi's words");
  delete trouble.refuse;
  dropClient(conn);
  trouble.status = 503;
  check((await failing()) === "unreachable", "a closed service is for the next run");
  delete trouble.status;
  dropClient(conn);
  books.company = 78;
  const count = (await rowsOf("products")).size;
  books.products.push({ ...books.products[0], id: 2, name: "Başka şirketin ürünü" });
  check((await failing()) === "notFound" && (await rowsOf("products")).size === count, "a key of another company's never mixes its records in");
  books.company = 77;
  check((await failing()) === null && (await rowsOf("products")).size === count + 1, "…and the sync goes on once it is the right one again");

  // The group: how often is everyone's, due runs go in order, stopping is one's own.
  check((await failure(() => updateKolaybiSync(ids.member, at.documents, { intervalMinutes: 15 }))) === "access", "only people with full access change a sync");
  await updateKolaybiSync(ids.owner, at.products, { intervalMinutes: 15 });
  const group = await db.select().from(databaseSync).where(eq(databaseSync.workspaceId, workspaceId));
  check(group.length === 5 && group.every((s) => s.intervalMinutes === 15 && s.nextRunAt !== null) && new Set(group.map((s) => (s.query as KolaybiQuery).group)).size === 1, "how often is set for all five");
  const due = new Date(Date.now() - 60_000);
  await db.update(databaseSync).set({ nextRunAt: due }).where(eq(databaseSync.workspaceId, workspaceId));
  await db.update(connection).set({ status: "needsAuth" }).where(eq(connection.id, conn));
  await runDueSyncs();
  check((await getKolaybiSync(ids.owner, at.associates))!.lastError === "unauthorized", "a connection that needs a new key says so");
  await db.update(connection).set({ status: "ready" }).where(eq(connection.id, conn));
  books.associates.push(associate(900, "Yeni Cari"));
  books.documents.push(document(8, "sale_invoice", 900, 5, 0));
  await db.update(databaseSync).set({ nextRunAt: due }).where(eq(databaseSync.workspaceId, workspaceId));
  await runDueSyncs();
  rows = await load();
  check(list(rows.documents.get("8")?.value("associate")) === rowIds("associates", "900"), "in a scheduled run a new customer comes before their first invoice", rows.documents.get("8"));

  await stopKolaybiSync(ids.owner, at.vaults);
  check((await getKolaybiSync(ids.owner, at.vaults)) === null && (await getKolaybiSync(ids.owner, at.documents)) !== null && (await db.select({ id: page.id }).from(page).where(eq(page.parentId, at.vaults))).length === 2, "stopping one keeps its rows and the others' syncs");
  check(calls.every((c) => (KOLAYBI_TOOLS as readonly string[]).includes(c.tool)), "nothing is ever written at KolayBi");

  console.log(`\n${passed} checks passed`);
} finally {
  for (const c of await db.select({ id: connection.id }).from(connection).where(inArray(connection.workspaceId, [workspaceId, otherWorkspace]))) dropClient(c.id);
  await db.delete(workspace).where(inArray(workspace.id, [workspaceId, otherWorkspace]));
  await db.delete(user).where(inArray(user.id, Object.values(ids)));
  http.close();
  hocuspocus.closeConnections();
  await (globalThis as unknown as { __leafdeskSql?: { end(): Promise<void> } }).__leafdeskSql?.end();
}
