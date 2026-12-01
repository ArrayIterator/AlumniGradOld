/**
 * `product.*`, `order.*`, `invoice.*` and `payment.*`: the commerce module.
 *
 * The product catalog is public (active products only); staff with
 * `product:create` manage it. Orders are dual-scope — a member or a staff
 * user buys from the catalog — so `order.create` resolves its caller like the
 * support methods do (see {@link resolveCaller} in `./support`). Invoices use
 * the existing `invoice:create` / `invoice:read` grants; `payment.record`
 * reuses `invoice:create` until a dedicated `payment:create` grant exists
 * (see the registry patch in the integrator report).
 *
 * Security invariants: all money is integer minor units computed server-side
 * from stored lines; invoice numbers are gapless-sequential per month; a
 * payment can never exceed the outstanding balance or land on a void invoice;
 * members can only fetch invoices whose order belongs to them.
 */

import { audit } from "../../audit";
import { hasGrant } from "../../auth/rbac";
import {
  createInvoice,
  createOrder,
  createProduct,
  getInvoice,
  listProducts,
  PRODUCT_KINDS,
  PRODUCT_STATUSES,
  recordPayment,
} from "../../content/commerce";
import { loadModuleTranslator, msg } from "../../content/i18n";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { email, int, oneOf, optStr, str } from "../params";
import { resolveCaller, staffTranslator, translatorFor } from "./support";

type P = Record<string, unknown>;

/** Maximum integer accepted for money / quantity params (stays inside BIGINT and JS safe integers). */
const MAX_MONEY = 9007199254740991;

function readItems(p: P, t: Awaited<ReturnType<typeof translatorFor>>) {
  if (!Array.isArray(p.items)) {
    throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: items must be an array"), {
      field: "items",
    });
  }
  return (p.items as unknown[]).map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: items must be an array"), {
        field: "items",
      });
    }
    const row = entry as Record<string, unknown>;
    if (typeof row.productId !== "string" || typeof row.quantity !== "number") {
      throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: items must be an array"), {
        field: "items",
      });
    }
    return { productId: row.productId, quantity: row.quantity };
  });
}

function readLines(p: P, t: Awaited<ReturnType<typeof translatorFor>>) {
  if (!Array.isArray(p.lines)) {
    throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: lines must be an array"), {
      field: "lines",
    });
  }
  return (p.lines as unknown[]).map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: lines must be an array"), {
        field: "lines",
      });
    }
    const row = entry as Record<string, unknown>;
    if (
      typeof row.description !== "string" ||
      typeof row.quantity !== "number" ||
      typeof row.unitPrice !== "number"
    ) {
      throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: lines must be an array"), {
        field: "lines",
      });
    }
    return {
      productId: row.productId === undefined || row.productId === null ? null : String(row.productId),
      description: row.description,
      quantity: row.quantity,
      unitPrice: row.unitPrice,
    };
  });
}

/** Commerce methods. */
export const commerceMethods: RpcRegistry = {
  "product.list": method<P>({
    auth: "public",
    module: "commerce",
    async handler(p, ctx) {
      // Optional caller: staff with `product:read` may filter by status, everyone else sees active only.
      let status: (typeof PRODUCT_STATUSES)[number] | undefined = "active";
      let locale = ctx.site.defaultLocale;
      try {
        const caller = await resolveCaller(ctx);
        locale = caller.locale;
        if (caller.scope === "users" && hasGrant(caller.grants, "product:read")) {
          status = p.status === undefined ? undefined : oneOf(p, "status", PRODUCT_STATUSES);
        }
      } catch {
        // Anonymous callers list the public catalog; resolveCaller only throws unauthenticated.
      }
      const t = await loadModuleTranslator(ctx.db, {
        locale,
        defaultLocale: ctx.site.defaultLocale,
        domain: "commerce",
        themesDir: ctx.config.themesDir,
        themeSlug: ctx.site.activeTheme,
      });
      return listProducts(
        ctx.db,
        { limit: int(p, "limit", 1, 100, 20), cursor: optStr(p, "cursor", 2048), status },
        t,
      );
    },
  }),

  "product.create": method<P>({
    auth: "users",
    grant: "product:create",
    module: "commerce",
    async handler(p, ctx) {
      const t = await staffTranslator(ctx, "commerce");
      const stock = p.stock === undefined || p.stock === null ? null : int(p, "stock", 0, 1000000000, 0);
      const product = await createProduct(
        ctx.db,
        {
          sku: str(p, "sku", 64),
          name: str(p, "name", 255),
          kind: oneOf(p, "kind", PRODUCT_KINDS),
          price: int(p, "price", 0, MAX_MONEY, 0),
          stock,
          status: oneOf(p, "status", PRODUCT_STATUSES, "draft"),
        },
        t,
      );
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "product.create",
        resourceType: "product",
        resourceId: product.id,
        after: { sku: product.sku, name: product.name, price: product.price },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return product;
    },
  }),

  "order.create": method<P>({
    auth: "public",
    module: "commerce",
    async handler(p, ctx) {
      const caller = await resolveCaller(ctx);
      const t = await translatorFor(ctx, "commerce", caller);
      const order = await createOrder(ctx.db, caller.scope, caller.ownerId, readItems(p, t), t);
      await audit(ctx.db, {
        actorUserId: caller.scope === "users" ? caller.ownerId : null,
        action: "order.create",
        resourceType: "order",
        resourceId: order.id,
        after: { orderNumber: order.orderNumber, total: order.total },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return order;
    },
  }),

  "invoice.create": method<P>({
    auth: "users",
    grant: "invoice:create",
    module: "commerce",
    async handler(p, ctx) {
      const t = await staffTranslator(ctx, "commerce");
      const dueAt = optStr(p, "dueAt", 40);
      if (dueAt !== null && Number.isNaN(Date.parse(dueAt))) {
        throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: dueAt must be an ISO date"), {
          field: "dueAt",
        });
      }
      const invoice = await createInvoice(
        ctx.db,
        {
          orderId: optStr(p, "orderId", 36),
          customerName: str(p, "customerName", 160),
          customerEmail: email(p, "customerEmail"),
          lines: readLines(p, t),
          discount: int(p, "discount", 0, MAX_MONEY, 0),
          taxRateBp: int(p, "taxRateBp", 0, 10000, 1100),
          dueAt,
        },
        t,
      );
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "invoice.create",
        resourceType: "invoice",
        resourceId: invoice.id,
        after: { invoiceNumber: invoice.invoiceNumber, total: invoice.totals.total },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return invoice;
    },
  }),

  "invoice.get": method<P>({
    auth: "public",
    module: "commerce",
    async handler(p, ctx) {
      const caller = await resolveCaller(ctx);
      const t = await translatorFor(ctx, "commerce", caller);
      if (caller.scope === "users" && !hasGrant(caller.grants, "invoice:read")) {
        throw new RpcError(
          RPC_ERRORS.forbidden,
          msg(t, "Missing grant: {{grant}}", { grant: "invoice:read" }),
        );
      }
      const invoice = await getInvoice(ctx.db, str(p, "id", 36));
      if (!invoice) {
        throw new RpcError(RPC_ERRORS.notFound, msg(t, "Invoice not found"));
      }
      if (caller.scope === "members" && invoice.orderMemberId !== caller.ownerId) {
        throw new RpcError(RPC_ERRORS.forbidden, msg(t, "You can only view your own invoices"));
      }
      return invoice;
    },
  }),

  "payment.record": method<P>({
    auth: "users",
    grant: "invoice:create",
    module: "commerce",
    async handler(p, ctx) {
      const t = await staffTranslator(ctx, "commerce");
      const invoice = await recordPayment(
        ctx.db,
        str(p, "invoiceId", 36),
        {
          method: str(p, "method", 32),
          amount: int(p, "amount", 1, MAX_MONEY, 0),
          gatewayReference: optStr(p, "gatewayReference", 128),
        },
        t,
      );
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "payment.record",
        resourceType: "invoice",
        resourceId: invoice.id,
        after: { invoiceNumber: invoice.invoiceNumber, balance: invoice.totals.balance },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return invoice;
    },
  }),
};
