import type { LookupAddress } from "node:dns";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedConnectorHost, AnswerTooLargeError, capResponse, checkConnectionUrl, connectionFetch, ConnectionFetchError, guardedLookup } from "./fetch";

const undiciFetch = vi.hoisted(() => vi.fn());
vi.mock("undici", async (original) => ({ ...(await original<typeof import("undici")>()), fetch: undiciFetch }));

const saved = process.env.CONNECTOR_ALLOWED_HOSTS;
afterEach(() => {
  if (saved === undefined) delete process.env.CONNECTOR_ALLOWED_HOSTS;
  else process.env.CONNECTOR_ALLOWED_HOSTS = saved;
});

const codeOf = (url: string) => {
  try {
    checkConnectionUrl(url);
    return "ok";
  } catch (error) {
    return error instanceof ConnectionFetchError ? error.code : "other";
  }
};

describe("checkConnectionUrl", () => {
  it("takes public https addresses", () => {
    expect(codeOf("https://mcp.slack.com/mcp")).toBe("ok");
    expect(codeOf("https://api.githubcopilot.com/mcp/")).toBe("ok");
    expect(codeOf("https://8.8.8.8/mcp")).toBe("ok");
  });

  it("refuses what isn't an https address", () => {
    expect(codeOf("not a url")).toBe("invalidUrl");
    expect(codeOf("http://mcp.example.com/mcp")).toBe("invalidUrl");
    expect(codeOf("ftp://mcp.example.com/mcp")).toBe("invalidUrl");
    expect(codeOf("file:///etc/passwd")).toBe("invalidUrl");
    expect(codeOf("https://user:secret@mcp.example.com/mcp")).toBe("invalidUrl");
    expect(codeOf(`https://example.com/${"a".repeat(2_100)}`)).toBe("invalidUrl");
  });

  it("refuses private addresses and local names", () => {
    for (const url of [
      "https://127.0.0.1/mcp",
      "https://10.1.2.3/mcp",
      "https://192.168.0.10/mcp",
      "https://172.16.5.4/mcp",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/mcp",
      "https://[fd00::1]/mcp",
      "https://[::ffff:127.0.0.1]/mcp",
      "https://0.0.0.0/mcp",
      "https://localhost/mcp",
      "https://intranet/mcp",
      "https://printer.local/mcp",
      "https://db.internal/mcp",
      "https://app.localhost/mcp",
    ]) {
      expect(codeOf(url), url).toBe("blocked");
    }
  });

  it("takes http web pages on the usual ports when fetching for a saved web page", () => {
    const web = (url: string) => {
      try {
        checkConnectionUrl(url, { web: true });
        return "ok";
      } catch (error) {
        return error instanceof ConnectionFetchError ? error.code : "other";
      }
    };
    expect(web("http://example.com/article")).toBe("ok");
    expect(web("https://example.com:8443/article")).toBe("ok");
    expect(web("http://example.com:22/")).toBe("blocked");
    expect(web("https://example.com:6379/")).toBe("blocked");
    expect(web("http://127.0.0.1/")).toBe("blocked");
    expect(web("http://169.254.169.254/latest/meta-data")).toBe("blocked");
    expect(web("http://printer.local/")).toBe("blocked");
    expect(web("ftp://example.com/")).toBe("invalidUrl");
    expect(web("http://user:pw@example.com/")).toBe("invalidUrl");
  });

  it("lets allowed hosts through, http included", () => {
    process.env.CONNECTOR_ALLOWED_HOSTS = "localhost:3211, mcp.lan";
    expect(codeOf("http://localhost:3211/mcp")).toBe("ok");
    expect(codeOf("http://mcp.lan/mcp")).toBe("ok");
    // Another port of an allowed host:port isn't allowed.
    expect(codeOf("http://localhost:3000/mcp")).toBe("invalidUrl");
    expect(codeOf("https://localhost:3000/mcp")).toBe("blocked");
    // A bare name opens the web's ports only, not every service on the host.
    expect(codeOf("http://mcp.lan:8080/mcp")).toBe("ok");
    process.env.CONNECTOR_ALLOWED_HOSTS = "mcp-gateway";
    expect(codeOf("http://mcp-gateway:6379/")).toBe("invalidUrl");
    expect(codeOf("https://mcp-gateway:6379/")).toBe("blocked");
    expect(codeOf("https://mcp-gateway/mcp")).toBe("ok");
  });

  it("never lets an address members give through CONNECTOR_ALLOWED_HOSTS, only WEB_FETCH_ALLOWED_HOSTS", () => {
    const savedWeb = process.env.WEB_FETCH_ALLOWED_HOSTS;
    const reach = (url: string, untrusted: { web?: boolean; untrusted: true }) => {
      try {
        checkConnectionUrl(url, untrusted);
        return "ok";
      } catch (error) {
        return error instanceof ConnectionFetchError ? error.code : "other";
      }
    };
    try {
      process.env.CONNECTOR_ALLOWED_HOSTS = "localhost:3211, mcp-gateway, 10.0.0.5";
      delete process.env.WEB_FETCH_ALLOWED_HOSTS;
      expect(reach("http://localhost:3211/", { web: true, untrusted: true })).toBe("blocked");
      expect(reach("http://mcp-gateway/", { web: true, untrusted: true })).toBe("blocked");
      expect(reach("https://10.0.0.5/file.pdf", { untrusted: true })).toBe("blocked");
      expect(reach("http://mcp-gateway/file.pdf", { untrusted: true })).toBe("invalidUrl");
      process.env.WEB_FETCH_ALLOWED_HOSTS = "wiki, 127.0.0.1:4000";
      expect(reach("http://wiki/page", { web: true, untrusted: true })).toBe("ok");
      expect(reach("http://127.0.0.1:4000/page", { web: true, untrusted: true })).toBe("ok");
      expect(reach("http://wiki:5432/", { web: true, untrusted: true })).toBe("blocked");
      expect(reach("http://127.0.0.1:4001/", { web: true, untrusted: true })).toBe("blocked");
      // Connections themselves don't reach the web list.
      expect(codeOf("https://wiki/mcp")).toBe("blocked");
    } finally {
      if (savedWeb === undefined) delete process.env.WEB_FETCH_ALLOWED_HOSTS;
      else process.env.WEB_FETCH_ALLOWED_HOSTS = savedWeb;
    }
  });
});

describe("allowedConnectorHost", () => {
  it("matches by name, or by name and port (the scheme's port when none is given)", () => {
    expect(allowedConnectorHost(new URL("https://mcp.lan/x"), ["mcp.lan"])).toBe(true);
    expect(allowedConnectorHost(new URL("https://mcp.lan/x"), ["mcp.lan:443"])).toBe(true);
    expect(allowedConnectorHost(new URL("http://mcp.lan/x"), ["mcp.lan:443"])).toBe(false);
    expect(allowedConnectorHost(new URL("https://MCP.LAN:8443/x"), ["mcp.lan:8443"])).toBe(true);
    expect(allowedConnectorHost(new URL("https://[::1]:8443/x"), ["::1:8443"])).toBe(true);
    expect(allowedConnectorHost(new URL("https://other.lan/x"), ["mcp.lan"])).toBe(false);
    expect(allowedConnectorHost(new URL("https://mcp.lan:9000/x"), ["mcp.lan"])).toBe(false);
  });
});

describe("capResponse", () => {
  const body = (chunks: number[]) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const size of chunks) controller.enqueue(new Uint8Array(size));
        controller.close();
      },
    });

  it("passes an answer within the limit through", async () => {
    const response = capResponse(new Response(body([4, 4]), { status: 200, headers: { "content-type": "application/json" } }), 10);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect((await response.arrayBuffer()).byteLength).toBe(8);
  });

  it("fails the body once more than the limit has come", async () => {
    const response = capResponse(new Response(body([6, 6, 6])), 10);
    await expect(response.arrayBuffer()).rejects.toBeInstanceOf(AnswerTooLargeError);
  });

  it("refuses an answer that says it is larger at once", () => {
    expect(() => capResponse(new Response("x".repeat(20), { headers: { "content-length": "20" } }), 10)).toThrow(AnswerTooLargeError);
  });

  it("leaves an answer without a body as it is", () => {
    const response = new Response(null, { status: 204 });
    expect(capResponse(response, 10)).toBe(response);
  });
});

describe("guardedLookup", () => {
  const lookupWith = (addresses: LookupAddress[], all = false) =>
    new Promise<{ error: NodeJS.ErrnoException | null; address: string | LookupAddress[] }>((resolve) =>
      guardedLookup(async () => addresses)("mcp.example.com", { all }, (error, address) => resolve({ error, address })),
    );

  it("answers with public addresses", async () => {
    expect(await lookupWith([{ address: "93.184.216.34", family: 4 }])).toEqual({ error: null, address: "93.184.216.34" });
    const all = await lookupWith([{ address: "93.184.216.34", family: 4 }, { address: "2606:2800:220:1::1", family: 6 }], true);
    expect(all.error).toBeNull();
    expect(all.address).toHaveLength(2);
  });

  it("refuses a host with any private address (a public one beside it doesn't help)", async () => {
    const mixed = await lookupWith([{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }]);
    expect(mixed.error?.code).toBe("EBLOCKED");
    const loopback = await lookupWith([{ address: "::1", family: 6 }]);
    expect(loopback.error?.code).toBe("EBLOCKED");
  });

  it("refuses a host without addresses", async () => {
    expect((await lookupWith([])).error?.code).toBe("ENOTFOUND");
  });
});

describe("connectionFetch", () => {
  afterEach(() => undiciFetch.mockReset());

  /** The headers of each request sent, after a redirect from a.lan to `location`. */
  async function headersAcross(location: string) {
    process.env.CONNECTOR_ALLOWED_HOSTS = "a.lan, b.lan";
    undiciFetch
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const response = await connectionFetch("http://a.lan/mcp", {
      headers: { authorization: "Bearer secret", cookie: "sid=1", "proxy-authorization": "Basic x", accept: "application/json" },
    });
    expect(await response.text()).toBe("ok");
    return undiciFetch.mock.calls.map(([, init]) => new Headers((init as { headers: HeadersInit }).headers));
  }

  it("keeps the credentials on a redirect within the same origin", async () => {
    const [, second] = await headersAcross("/other");
    expect(second.get("authorization")).toBe("Bearer secret");
    expect(second.get("cookie")).toBe("sid=1");
  });

  it("gives a redirect back as it is when it may not leave", async () => {
    process.env.CONNECTOR_ALLOWED_HOSTS = "a.lan, b.lan";
    undiciFetch.mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: "http://b.lan/mcp" } }));
    const response = await connectionFetch("http://a.lan/mcp", { method: "DELETE" }, { stay: true });
    expect(response.status).toBe(301);
    expect(undiciFetch).toHaveBeenCalledTimes(1);
  });

  it("drops the credentials on a redirect to another origin", async () => {
    const [first, second] = await headersAcross("http://b.lan/mcp");
    expect(first.get("authorization")).toBe("Bearer secret");
    expect(undiciFetch.mock.calls[1][0].toString()).toBe("http://b.lan/mcp");
    expect(second.get("authorization")).toBeNull();
    expect(second.get("cookie")).toBeNull();
    expect(second.get("proxy-authorization")).toBeNull();
    expect(second.get("accept")).toBe("application/json");
  });
});
