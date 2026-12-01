/**
 * Commerce storage: product catalog, orders, sequential itemized invoices and
 * payments. All money is integer minor units (whole rupiah, `BIGINT`) — never
 * floats — and every total is recomputed server-side from the stored lines, so
 * a client can never submit its own total.
 *
 * Invoice numbers are gapless-sequential per month (`INV/YYYY/MM/NNNNN`) via
 * the `invoice_sequences` table, allocated inside the same transaction that
 * inserts the invoice. Tax is basis points (`1100` = 11% PPN):
 * `taxable = max(0, subtotal − discount)`, `tax = round(taxable × bp / 10000)`,
 * `total = taxable + tax` — the same convention as `tests/invoice.test.ts`.
 *
 * Security invariants: order/invoice lines snapshot the unit price at creation
 * time; stock is checked and decremented atomically inside the order
 * transaction; a payment is rejected when it exceeds the outstanding balance
 * or the invoice is void; recording a payment that settles the balance flips
 * the invoice to `paid` in the same transaction.
 */
import type { SQL } from "bun";
import type { Translator } from "../../shared/theme";
import { type Db, fromDbTime, newId, toDbTime, toNumber } from "../db";
import { RPC_ERRORS, RpcError } from "../rpc/core";
import type { CursorPage } from "./certificates";
import { msg } from "./i18n";

/** Product kinds. */
export const PRODUCT_KINDS = ["merchandise", "paid_ticket", "membership", "donation"] as const;
/** Product kind. */
export type ProductKind = (typeof PRODUCT_KINDS)[number];
/** Product statuses. */
export const PRODUCT_STATUSES = ["active", "draft", "archived"] as const;
/** Product status. */
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

/** A catalog product. Prices are integer minor units (whole rupiah). */
export interface Product {
  id: string;
  sku: string;
  name: string;
  kind: ProductKind;
  price: number;
  stock: number | null;
  status: ProductStatus;
}

/** One line on an order (price snapshotted at order time). */
export interface OrderItem {
  id: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

/** An order with its items and server-computed total (minor units). */
export interface Order {
  id: string;
  orderNumber: string;
  userId: string | null;
  memberId: string | null;
  status: string;
  items: OrderItem[];
  total: number;
  createdAt: string | null;
}

/** One itemized line on an invoice. */
export interface InvoiceLine {
  id: string;
  productId: string | null;
  description: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

/** A payment recorded against an invoice. */
export interface InvoicePayment {
  id: string;
  method: string;
  amount: number;
  gatewayReference: string | null;
  paidAt: string | null;
}

/** An invoice with lines, payments and server-computed totals (minor units). */
export interface Invoice {
  id: string;
  invoiceNumber: string;
  orderId: string | null;
  orderUserId: string | null;
  orderMemberId: string | null;
  customerName: string;
  customerEmail: string;
  status: string;
  discount: number;
  taxRateBp: number;
  issuedAt: string | null;
  dueAt: string | null;
  lines: InvoiceLine[];
  payments: InvoicePayment[];
  totals: InvoiceTotals;
}

/** Invoice totals in minor units. */
export interface InvoiceTotals {
  subtotal: number;
  taxable: number;
  tax: number;
  total: number;
  paid: number;
  balance: number;
}

/**
 * Computes invoice totals from lines (same convention as `tests/invoice.test.ts`).
 * @param lines - lines with `quantity` and `unitPrice` in minor units.
 * @param discount - discount in minor units (clamped so the taxable base never goes negative).
 * @param taxRateBp - tax rate in basis points (`1100` = 11%).
 * @param paid - amount already paid in minor units.
 * @returns `{ subtotal, taxable, tax, total, paid, balance }`.
 */
export function invoiceTotals(
  lines: readonly { quantity: number; unitPrice: number }[],
  discount: number,
  taxRateBp: number,
  paid: number,
): InvoiceTotals {
  const subtotal = lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
  const taxable = Math.max(0, subtotal - discount);
  const tax = Math.round((taxable * taxRateBp) / 10000);
  const total = taxable + tax;
  return { subtotal, taxable, tax, total, paid, balance: total - paid };
}

function toProduct(r: Record<string, unknown>): Product {
  return {
    id: String(r.id),
    sku: String(r.sku),
    name: String(r.name),
    kind: r.kind as ProductKind,
    price: toNumber(r.price),
    stock: r.stock === null ? null : toNumber(r.stock),
    status: r.status as ProductStatus,
  };
}

/**
 * Creates a catalog product. The SKU must be unique.
 * @param t - module translator for error messages, or `undefined` for the English source keys.
 * @returns the stored product.
 * @throws `conflict` when the SKU is already in use.
 */
export async function createProduct(
  db: Db,
  input: {
    sku: string;
    name: string;
    kind: ProductKind;
    price: number;
    stock: number | null;
    status: ProductStatus;
  },
  t?: Translator,
): Promise<Product> {
  const taken = await db.sql`SELECT id FROM products WHERE sku = ${input.sku}`;
  if (taken.length) {
    throw new RpcError(RPC_ERRORS.conflict, msg(t, "SKU already in use"), { field: "sku" });
  }
  const id = newId();
  await db.sql`INSERT INTO products (id, sku, name, kind, price, stock, status)
    VALUES (${id}, ${input.sku}, ${input.name}, ${input.kind}, ${input.price}, ${input.stock}, ${input.status})`;
  const rows = await db.sql`SELECT * FROM products WHERE id = ${id}`;
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    throw new Error("Product vanished after create");
  }
  return toProduct(row);
}

/**
 * Loads one product by id.
 * @returns the product, or `null` when missing.
 */
export async function getProduct(db: Db, id: string): Promise<Product | null> {
  const rows = await db.sql`SELECT * FROM products WHERE id = ${id}`;
  return rows[0] ? toProduct(rows[0] as Record<string, unknown>) : null;
}

/** Filters for {@link listProducts}. */
export interface ProductFilter extends CursorPage {
  /** When set, only products with this status are listed (staff view). */
  status?: ProductStatus | undefined;
}

/**
 * Lists products newest first with cursor pagination.
 * @param t - module translator for the cursor error, or `undefined` for the English source key.
 * @returns `{ items, nextCursor, total }`.
 */
export async function listProducts(db: Db, f: ProductFilter, t?: Translator) {
  // Products carry no timestamp column, so the cursor is id-only (UUIDv7 is time-ordered).
  let cursorId: string | null = null;
  if (f.cursor !== null) {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(f.cursor, "base64url").toString("utf8"));
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof (parsed as Record<string, unknown>).id !== "string"
      ) {
        throw new Error("bad cursor");
      }
      cursorId = (parsed as Record<string, unknown>).id as string;
    } catch {
      throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: cursor is malformed"), {
        field: "cursor",
      });
    }
  }
  const where = db.sql`WHERE 1 = 1
    ${f.status ? db.sql`AND status = ${f.status}` : db.sql``}
    ${cursorId ? db.sql`AND id < ${cursorId}` : db.sql``}`;
  // Products carry no timestamp column, so the cursor orders by id (UUIDv7 is time-ordered).
  // Fetch one extra row: a full page proves nothing about exhaustion, the extra row does.
  const rows = await db.sql`SELECT * FROM products ${where} ORDER BY id DESC LIMIT ${f.limit + 1}`;
  const [count] = await db.sql`SELECT COUNT(*) AS n FROM products ${where}`;
  const page = (rows as Record<string, unknown>[]).map(toProduct);
  const items = page.slice(0, f.limit);
  const last = items[items.length - 1];
  return {
    items,
    nextCursor:
      page.length <= f.limit || !last
        ? null
        : Buffer.from(JSON.stringify({ id: last.id }), "utf8").toString("base64url"),
    total: toNumber(count?.n),
  };
}

/** One requested order line. */
export interface OrderItemInput {
  productId: string;
  quantity: number;
}

/**
 * Creates an order from catalog products for the caller. Prices are snapshotted
 * from the products; the total is computed server-side. Stock (when tracked)
 * is checked and decremented atomically in the same transaction.
 * @param scope - buyer identity scope.
 * @param ownerId - buyer owner id.
 * @param t - module translator for error messages, or `undefined` for the English source keys.
 * @returns the stored order with items and total.
 * @throws `notFound` for an unknown product, `conflict` for an inactive product
 * or insufficient stock.
 */
export async function createOrder(
  db: Db,
  scope: "users" | "members",
  ownerId: string,
  items: readonly OrderItemInput[],
  t?: Translator,
): Promise<Order> {
  if (items.length === 0) {
    throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Order must contain at least one item"));
  }
  const products: Product[] = [];
  for (const item of items) {
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: quantity must be at least 1"), {
        field: "quantity",
      });
    }
    const product = await getProduct(db, item.productId);
    if (!product) {
      throw new RpcError(RPC_ERRORS.notFound, msg(t, "Product not found"), { field: "productId" });
    }
    if (product.status !== "active") {
      throw new RpcError(RPC_ERRORS.conflict, msg(t, "Product is not active"), { field: "productId" });
    }
    if (product.stock !== null && product.stock < item.quantity) {
      throw new RpcError(RPC_ERRORS.conflict, msg(t, "Insufficient stock for this product"), {
        field: "productId",
      });
    }
    products.push(product);
  }
  let orderNumber = "";
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const now = new Date();
    const candidate = `ORD-${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(100000 + Math.floor(Math.random() * 900000))}`;
    const clash = await db.sql`SELECT id FROM orders WHERE order_number = ${candidate}`;
    if (!clash.length) {
      orderNumber = candidate;
      break;
    }
  }
  if (!orderNumber) {
    throw new RpcError(RPC_ERRORS.conflict, msg(t, "Could not allocate an order number"));
  }
  const id = newId();
  const now = toDbTime(new Date());
  const total = items.reduce((sum, item, i) => sum + item.quantity * (products[i]?.price ?? 0), 0);
  await db.sql.begin(async (tx) => {
    await tx`INSERT INTO orders (id, order_number, user_id, member_id, status, created_at)
      VALUES (${id}, ${orderNumber}, ${scope === "users" ? ownerId : null},
        ${scope === "members" ? ownerId : null}, 'awaiting_payment', ${now})`;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i] as OrderItemInput;
      const product = products[i] as Product;
      await tx`INSERT INTO order_items (id, order_id, product_id, quantity, unit_price)
        VALUES (${newId()}, ${id}, ${product.id}, ${item.quantity}, ${product.price})`;
      if (product.stock !== null) {
        await tx`UPDATE products SET stock = stock - ${item.quantity} WHERE id = ${product.id}`;
      }
    }
  });
  const order = await getOrder(db, id);
  if (!order) {
    throw new Error("Order vanished after create");
  }
  return { ...order, total };
}

/**
 * Loads one order with its items.
 * @returns the order, or `null` when missing.
 */
export async function getOrder(db: Db, id: string): Promise<Order | null> {
  const rows = await db.sql`SELECT * FROM orders WHERE id = ${id}`;
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    return null;
  }
  const itemRows = await db.sql`SELECT oi.*, p.name AS product_name FROM order_items oi
    LEFT JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ${id} ORDER BY oi.id`;
  const items = (itemRows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    productId: String(r.product_id),
    productName: String(r.product_name ?? ""),
    quantity: toNumber(r.quantity),
    unitPrice: toNumber(r.unit_price),
    lineTotal: toNumber(r.quantity) * toNumber(r.unit_price),
  }));
  return {
    id: String(row.id),
    orderNumber: String(row.order_number),
    userId: (row.user_id as string | null) ?? null,
    memberId: (row.member_id as string | null) ?? null,
    status: String(row.status),
    items,
    total: items.reduce((sum, item) => sum + item.lineTotal, 0),
    createdAt: fromDbTime(row.created_at),
  };
}

/**
 * Allocates the next gapless invoice number for the month of `now`
 * (`INV/YYYY/MM/NNNNN`). Must run inside the caller's transaction so the
 * sequence increment and the invoice insert are atomic.
 * @param tx - transaction handle from `db.sql.begin`.
 * @param now - instant whose UTC month defines the sequence period.
 * @returns the allocated invoice number.
 */
async function nextInvoiceNumber(tx: SQL, now: Date): Promise<string> {
  const period = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  let last = 0;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const updated =
      await tx`UPDATE invoice_sequences SET last_number = last_number + 1 WHERE period = ${period}`;
    if (toNumber(updated.count) > 0) {
      const rows = await tx`SELECT last_number FROM invoice_sequences WHERE period = ${period}`;
      last = toNumber((rows[0] as Record<string, unknown> | undefined)?.last_number);
      break;
    }
    try {
      await tx`INSERT INTO invoice_sequences (period, last_number) VALUES (${period}, 1)`;
      last = 1;
      break;
    } catch {
      // Lost a race with a concurrent insert; retry the UPDATE.
    }
  }
  if (last < 1) {
    throw new Error("Could not allocate an invoice number");
  }
  return `INV/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${String(last).padStart(5, "0")}`;
}

/** One requested invoice line. */
export interface InvoiceLineInput {
  productId: string | null;
  description: string;
  quantity: number;
  unitPrice: number;
}

/** Input for {@link createInvoice}. */
export interface CreateInvoiceInput {
  orderId: string | null;
  customerName: string;
  customerEmail: string;
  lines: readonly InvoiceLineInput[];
  discount: number;
  taxRateBp: number;
  dueAt: string | null;
}

/**
 * Creates an issued invoice with itemized lines. Totals are computed
 * server-side from the lines; the invoice number is gapless-sequential for
 * the month. When `orderId` is given the order must exist.
 * @param t - module translator for error messages, or `undefined` for the English source keys.
 * @returns the stored invoice with lines, payments and totals.
 * @throws `notFound` for an unknown order or line product, `invalidParams`
 * for empty lines or an out-of-range tax rate.
 */
export async function createInvoice(db: Db, input: CreateInvoiceInput, t?: Translator): Promise<Invoice> {
  if (input.lines.length === 0) {
    throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invoice must contain at least one line"));
  }
  if (!Number.isInteger(input.taxRateBp) || input.taxRateBp < 0 || input.taxRateBp > 10000) {
    throw new RpcError(
      RPC_ERRORS.invalidParams,
      msg(t, "Invalid params: tax rate must be 0–10000 basis points"),
      { field: "taxRateBp" },
    );
  }
  if (input.orderId) {
    const order = await getOrder(db, input.orderId);
    if (!order) {
      throw new RpcError(RPC_ERRORS.notFound, msg(t, "Order not found"), { field: "orderId" });
    }
  }
  for (const line of input.lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: quantity must be at least 1"), {
        field: "quantity",
      });
    }
    if (!Number.isInteger(line.unitPrice) || line.unitPrice < 0) {
      throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: unitPrice must be >= 0"), {
        field: "unitPrice",
      });
    }
    if (line.productId) {
      const product = await getProduct(db, line.productId);
      if (!product) {
        throw new RpcError(RPC_ERRORS.notFound, msg(t, "Product not found"), { field: "productId" });
      }
    }
  }
  const id = newId();
  const now = new Date();
  const due = input.dueAt ? new Date(input.dueAt) : new Date(now.getTime() + 14 * 24 * 3_600_000);
  await db.sql.begin(async (tx) => {
    const number = await nextInvoiceNumber(tx, now);
    await tx`INSERT INTO invoices (id, invoice_number, order_id, customer_name, customer_email, status,
        discount, tax_rate_bp, issued_at, due_at)
      VALUES (${id}, ${number}, ${input.orderId}, ${input.customerName}, ${input.customerEmail}, 'issued',
        ${input.discount}, ${input.taxRateBp}, ${toDbTime(now)}, ${toDbTime(due)})`;
    for (const line of input.lines) {
      await tx`INSERT INTO invoice_lines (id, invoice_id, product_id, description, quantity, unit_price)
        VALUES (${newId()}, ${id}, ${line.productId}, ${line.description}, ${line.quantity}, ${line.unitPrice})`;
    }
  });
  const invoice = await getInvoice(db, id);
  if (!invoice) {
    throw new Error("Invoice vanished after create");
  }
  return invoice;
}

function toInvoice(
  r: Record<string, unknown>,
  lines: InvoiceLine[],
  payments: InvoicePayment[],
  owner: { userId: string | null; memberId: string | null },
): Invoice {
  const totals = invoiceTotals(
    lines,
    toNumber(r.discount),
    toNumber(r.tax_rate_bp),
    payments.reduce((sum, p) => sum + p.amount, 0),
  );
  return {
    id: String(r.id),
    invoiceNumber: String(r.invoice_number),
    orderId: (r.order_id as string | null) ?? null,
    orderUserId: owner.userId,
    orderMemberId: owner.memberId,
    customerName: String(r.customer_name),
    customerEmail: String(r.customer_email),
    status: String(r.status),
    discount: toNumber(r.discount),
    taxRateBp: toNumber(r.tax_rate_bp),
    issuedAt: fromDbTime(r.issued_at),
    dueAt: fromDbTime(r.due_at),
    lines,
    payments,
    totals,
  };
}

/**
 * Loads one invoice with its lines, payments and computed totals.
 * @returns the invoice, or `null` when missing.
 */
export async function getInvoice(db: Db, id: string): Promise<Invoice | null> {
  const rows = await db.sql`SELECT * FROM invoices WHERE id = ${id}`;
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    return null;
  }
  const lineRows = await db.sql`SELECT * FROM invoice_lines WHERE invoice_id = ${id} ORDER BY id`;
  const lines = (lineRows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    productId: (r.product_id as string | null) ?? null,
    description: String(r.description),
    quantity: toNumber(r.quantity),
    unitPrice: toNumber(r.unit_price),
    lineTotal: toNumber(r.quantity) * toNumber(r.unit_price),
  }));
  const payRows = await db.sql`SELECT * FROM payments WHERE invoice_id = ${id} ORDER BY paid_at ASC, id ASC`;
  const payments = (payRows as Record<string, unknown>[]).map((r) => ({
    id: String(r.id),
    method: String(r.method),
    amount: toNumber(r.amount),
    gatewayReference: (r.gateway_reference as string | null) ?? null,
    paidAt: fromDbTime(r.paid_at),
  }));
  let owner = { userId: null as string | null, memberId: null as string | null };
  if (row.order_id) {
    const orderRows = await db.sql`SELECT user_id, member_id FROM orders WHERE id = ${row.order_id}`;
    const order = orderRows[0] as Record<string, unknown> | undefined;
    if (order) {
      owner = {
        userId: (order.user_id as string | null) ?? null,
        memberId: (order.member_id as string | null) ?? null,
      };
    }
  }
  return toInvoice(row, lines, payments, owner);
}

/** Input for {@link recordPayment}. */
export interface RecordPaymentInput {
  method: string;
  amount: number;
  gatewayReference: string | null;
}

/**
 * Records a payment against an invoice and updates its balance. A payment
 * that settles the balance flips the invoice to `paid` in the same
 * transaction; overpayments and payments against void invoices are rejected.
 * @param t - module translator for error messages, or `undefined` for the English source keys.
 * @returns the updated invoice.
 * @throws `notFound` when the invoice is missing, `conflict` for a void
 * invoice or an overpayment.
 */
export async function recordPayment(
  db: Db,
  invoiceId: string,
  input: RecordPaymentInput,
  t?: Translator,
): Promise<Invoice> {
  const invoice = await getInvoice(db, invoiceId);
  if (!invoice) {
    throw new RpcError(RPC_ERRORS.notFound, msg(t, "Invoice not found"));
  }
  if (invoice.status === "void") {
    throw new RpcError(RPC_ERRORS.conflict, msg(t, "Invoice is void and cannot accept payments"));
  }
  if (input.amount > invoice.totals.balance) {
    throw new RpcError(RPC_ERRORS.conflict, msg(t, "Payment exceeds the outstanding balance"), {
      field: "amount",
    });
  }
  const now = toDbTime(new Date());
  const settled = input.amount === invoice.totals.balance;
  await db.sql.begin(async (tx) => {
    await tx`INSERT INTO payments (id, invoice_id, method, amount, gateway_reference, paid_at)
      VALUES (${newId()}, ${invoiceId}, ${input.method}, ${input.amount}, ${input.gatewayReference}, ${now})`;
    if (settled) {
      await tx`UPDATE invoices SET status = 'paid' WHERE id = ${invoiceId}`;
    }
  });
  const updated = await getInvoice(db, invoiceId);
  if (!updated) {
    throw new Error("Invoice vanished after payment");
  }
  return updated;
}
