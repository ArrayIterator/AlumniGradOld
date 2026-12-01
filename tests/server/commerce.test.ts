import { beforeAll, describe, expect, test } from "bun:test";
import { createMember } from "../../src/server/accounts";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import { newId } from "../../src/server/db";
import { RPC_ERRORS } from "../../src/server/rpc/core";
import { certificateMethods } from "../../src/server/rpc/methods/certificates";
import { commerceMethods } from "../../src/server/rpc/methods/commerce";
import { supportMethods } from "../../src/server/rpc/methods/support";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";
import { freshDb, PASSWORD } from "./helpers";

const SITE = "https://alumni.alumnigrad.example";

type Loose = Record<string, unknown>;
type Auth = { cookie: string; csrf: string };

/** Boots the app with the E2 registries merged in (registry.ts wiring is the integrator's step). */
async function bootE2() {
  const db = await freshDb();
  const settings = new SettingsStore(db);
  const config = loadConfig({ NODE_ENV: "test" });
  const fetch = createApp(
    { db, config, settings, limiter: new MemoryRateLimiter() },
    { ...registry, ...certificateMethods, ...supportMethods, ...commerceMethods },
  );
  const site = await settings.get();
  const rpc = async (method: string, params: object = {}, auth?: Auth) => {
    const res = await fetch(
      new Request(`${SITE}/api/rpc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(auth ? { cookie: auth.cookie, "x-csrf-token": auth.csrf } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
    );
    return { res, body: (await res.json()) as { result?: Loose; error?: { code: number; message: string } } };
  };
  const login = async (scope: "users" | "members", loginName: string): Promise<Auth> => {
    const { res, body } = await rpc("auth.login", { scope, login: loginName, password: PASSWORD });
    return {
      cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "",
      csrf: body.result?.csrfToken as string,
    };
  };
  const userId = async (username: string, roles: string[]) => {
    const { createUser } = await import("../../src/server/accounts");
    return createUser(
      db,
      {
        email: `${username}@alumnigrad.example`,
        username,
        displayName: username,
        password: PASSWORD,
        status: "active",
        roles,
      },
      site,
    );
  };
  return { db, settings, config, fetch, rpc, login, userId, site };
}

let app: Awaited<ReturnType<typeof bootE2>>;
let admin: Auth;
let author: Auth;
let memberA: Auth;
let memberB: Auth;
let hoodieId = "";
let ticketProductId = "";
let tumblerId = "";

async function createProduct(auth: Auth, params: object) {
  const { body } = await app.rpc("product.create", params, auth);
  expect(body.error).toBeUndefined();
  return body.result as Loose;
}

beforeAll(async () => {
  app = await bootE2();
  await app.userId("root", ["superadmin"]);
  await app.userId("writer", ["author"]);
  await createMember(
    app.db,
    {
      email: "alice@acme.test",
      displayName: "Alice",
      organization: "Acme",
      password: PASSWORD,
      status: "active",
    },
    app.site,
  );
  await createMember(
    app.db,
    {
      email: "bob@acme.test",
      displayName: "Bob",
      organization: "Acme",
      password: PASSWORD,
      status: "active",
    },
    app.site,
  );
  admin = await app.login("users", "root");
  author = await app.login("users", "writer");
  memberA = await app.login("members", "alice@acme.test");
  memberB = await app.login("members", "bob@acme.test");
  hoodieId = (
    await createProduct(admin, {
      sku: "HOODIE-NAVY-L",
      name: "Alumni Hoodie (Navy) · L",
      kind: "merchandise",
      price: 285000,
      stock: 10,
      status: "active",
    })
  ).id as string;
  ticketProductId = (
    await createProduct(admin, {
      sku: "TKT-HOMECOMING-GEN",
      name: "Homecoming 2026 — General",
      kind: "paid_ticket",
      price: 350000,
      stock: null,
      status: "active",
    })
  ).id as string;
  tumblerId = (
    await createProduct(admin, {
      sku: "TUMBLER-001",
      name: "Insulated Tumbler",
      kind: "merchandise",
      price: 145000,
      stock: 2,
      status: "draft",
    })
  ).id as string;
});

describe("commerce", () => {
  test("public catalog lists active products only; staff can filter drafts", async () => {
    const pub = await app.rpc("product.list", {});
    const names = ((pub.body.result as Loose).items as Loose[]).map((p) => p.name as string);
    expect(names).toContain("Alumni Hoodie (Navy) · L");
    expect(names).not.toContain("Insulated Tumbler");
    const staff = await app.rpc("product.list", { status: "draft" }, admin);
    const staffNames = ((staff.body.result as Loose).items as Loose[]).map((p) => p.name as string);
    expect(staffNames).toContain("Insulated Tumbler");
  });

  test("product.create is staff-only and SKUs are unique", async () => {
    const denied = await app.rpc(
      "product.create",
      { sku: "X-1", name: "X", kind: "merchandise", price: 1000, stock: null, status: "active" },
      author,
    );
    expect(denied.body.error?.code).toBe(RPC_ERRORS.forbidden);
    const clash = await app.rpc(
      "product.create",
      { sku: "HOODIE-NAVY-L", name: "Copy", kind: "merchandise", price: 1000, stock: null, status: "active" },
      admin,
    );
    expect(clash.body.error?.code).toBe(RPC_ERRORS.conflict);
  });

  test("order.create totals server-side and decrements stock", async () => {
    const { body } = await app.rpc(
      "order.create",
      {
        items: [
          { productId: ticketProductId, quantity: 2 },
          { productId: hoodieId, quantity: 1 },
        ],
      },
      memberA,
    );
    expect(body.error).toBeUndefined();
    const order = body.result as Loose;
    expect(order.orderNumber as string).toMatch(/^ORD-\d{6}-\d{6}$/);
    expect(order.total).toBe(985000);
    expect(order.status).toBe("awaiting_payment");
    const rows = await app.db.sql`SELECT stock FROM products WHERE id = ${hoodieId}`;
    expect(Number((rows[0] as Record<string, unknown>).stock)).toBe(9);
  });

  test("order.create rejects inactive products, bad stock and empty items", async () => {
    const draft = await app.rpc("order.create", { items: [{ productId: tumblerId, quantity: 1 }] }, memberA);
    expect(draft.body.error?.code).toBe(RPC_ERRORS.conflict);
    const over = await app.rpc("order.create", { items: [{ productId: hoodieId, quantity: 999 }] }, memberA);
    expect(over.body.error?.code).toBe(RPC_ERRORS.conflict);
    const empty = await app.rpc("order.create", { items: [] }, memberA);
    expect(empty.body.error?.code).toBe(RPC_ERRORS.invalidParams);
    const unknown = await app.rpc("order.create", { items: [{ productId: newId(), quantity: 1 }] }, memberA);
    expect(unknown.body.error?.code).toBe(RPC_ERRORS.notFound);
  });

  test("invoice numbers are gapless-sequential per month and totals sum", async () => {
    const mk = async () => {
      const { body } = await app.rpc(
        "invoice.create",
        {
          customerName: "Alice",
          customerEmail: "alice@acme.test",
          lines: [
            {
              productId: ticketProductId,
              description: "Homecoming 2026 — General",
              quantity: 2,
              unitPrice: 350000,
            },
            { productId: hoodieId, description: "Alumni Hoodie (Navy) · L", quantity: 1, unitPrice: 285000 },
          ],
          discount: 50000,
          taxRateBp: 1100,
        },
        admin,
      );
      expect(body.error).toBeUndefined();
      return body.result as Loose;
    };
    const inv1 = await mk();
    const inv2 = await mk();
    const inv3 = await mk();
    for (const inv of [inv1, inv2, inv3]) {
      expect(inv.invoiceNumber as string).toMatch(/^INV\/\d{4}\/(0[1-9]|1[0-2])\/\d{5}$/);
    }
    const seq = [inv1, inv2, inv3].map((inv) => Number((inv.invoiceNumber as string).slice(-5)));
    expect(seq[1]).toBe((seq[0] as number) + 1);
    expect(seq[2]).toBe((seq[1] as number) + 1);
    const totals = inv1.totals as unknown as Record<string, number>;
    expect(totals).toMatchObject({
      subtotal: 985000,
      taxable: 935000,
      tax: 102850,
      total: 1037850,
      paid: 0,
      balance: 1037850,
    });
    const { subtotal = 0, taxable = 0, tax = 0, total = 0 } = totals;
    expect(subtotal - taxable).toBe(50000);
    expect(taxable + tax).toBe(total);
  });

  test("discount above the subtotal clamps the total to zero", async () => {
    const { body } = await app.rpc(
      "invoice.create",
      {
        customerName: "Alice",
        customerEmail: "alice@acme.test",
        lines: [{ productId: null, description: "Donation", quantity: 1, unitPrice: 100000 }],
        discount: 5000000,
        taxRateBp: 1100,
      },
      admin,
    );
    expect(body.error).toBeUndefined();
    expect((body.result as Loose).totals as unknown as Record<string, number>).toMatchObject({
      subtotal: 100000,
      taxable: 0,
      tax: 0,
      total: 0,
    });
  });

  test("payment.record settles the balance and flips the invoice to paid; overpayment is rejected", async () => {
    const orderRes = await app.rpc(
      "order.create",
      { items: [{ productId: hoodieId, quantity: 1 }] },
      memberA,
    );
    const order = orderRes.body.result as Loose;
    const invRes = await app.rpc(
      "invoice.create",
      {
        orderId: order.id as string,
        customerName: "Alice",
        customerEmail: "alice@acme.test",
        lines: [
          { productId: hoodieId, description: "Alumni Hoodie (Navy) · L", quantity: 1, unitPrice: 285000 },
        ],
        discount: 0,
        taxRateBp: 1100,
      },
      admin,
    );
    const invoice = invRes.body.result as Loose;
    const total = (invoice.totals as unknown as Record<string, number>).total ?? 0;
    expect(total).toBe(316350);

    const over = await app.rpc(
      "payment.record",
      { invoiceId: invoice.id as string, method: "QRIS", amount: total + 1 },
      admin,
    );
    expect(over.body.error?.code).toBe(RPC_ERRORS.conflict);
    const partial = await app.rpc(
      "payment.record",
      { invoiceId: invoice.id as string, method: "QRIS", amount: 100000, gatewayReference: "QR-1" },
      admin,
    );
    expect(partial.body.error).toBeUndefined();
    expect((partial.body.result as Loose).totals as unknown as Record<string, number>).toMatchObject({
      paid: 100000,
      balance: 216350,
    });
    expect((partial.body.result as Loose).status).toBe("issued");
    const settled = await app.rpc(
      "payment.record",
      { invoiceId: invoice.id as string, method: "QRIS", amount: 216350, gatewayReference: "QR-2" },
      admin,
    );
    expect(settled.body.error).toBeUndefined();
    expect((settled.body.result as Loose).status).toBe("paid");
    expect((settled.body.result as Loose).totals as unknown as Record<string, number>).toMatchObject({
      paid: 316350,
      balance: 0,
    });

    // The settled invoice belongs to memberA's order: memberA can read it, memberB cannot.
    const own = await app.rpc("invoice.get", { id: invoice.id as string }, memberA);
    expect(own.body.error).toBeUndefined();
    const other = await app.rpc("invoice.get", { id: invoice.id as string }, memberB);
    expect(other.body.error?.code).toBe(RPC_ERRORS.forbidden);
    const anon = await app.rpc("invoice.get", { id: invoice.id as string });
    expect(anon.body.error?.code).toBe(RPC_ERRORS.unauthenticated);
  });

  test("invoice.create is staff-only and validates its references", async () => {
    const denied = await app.rpc(
      "invoice.create",
      {
        customerName: "Alice",
        customerEmail: "alice@acme.test",
        lines: [{ productId: null, description: "x", quantity: 1, unitPrice: 100 }],
      },
      author,
    );
    expect(denied.body.error?.code).toBe(RPC_ERRORS.forbidden);
    const badOrder = await app.rpc(
      "invoice.create",
      {
        orderId: newId(),
        customerName: "Alice",
        customerEmail: "alice@acme.test",
        lines: [{ productId: null, description: "x", quantity: 1, unitPrice: 100 }],
      },
      admin,
    );
    expect(badOrder.body.error?.code).toBe(RPC_ERRORS.notFound);
    const empty = await app.rpc(
      "invoice.create",
      { customerName: "Alice", customerEmail: "alice@acme.test", lines: [] },
      admin,
    );
    expect(empty.body.error?.code).toBe(RPC_ERRORS.invalidParams);
  });
});
