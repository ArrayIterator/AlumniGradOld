import { describe, expect, test } from "bun:test";
import { type Invoice, invoices, invoiceTotals } from "../mockup/src/lib/fixtures";

const base: Invoice = {
  id: "inv_t",
  number: "INV/2026/12/00009",
  orderId: "ord_t",
  customer: "Test",
  customerType: "member",
  email: "t@example.com",
  status: "issued",
  issuedAt: "2026-12-01T00:00:00Z",
  dueAt: "2026-12-15T00:00:00Z",
  discount: 0,
  taxRate: 0.11,
  payments: [],
  lines: [
    { productId: "prd_1", description: "Ticket", qty: 2, unitPrice: 350000 },
    { productId: "prd_2", description: "Hoodie", qty: 1, unitPrice: 285000 },
  ],
};

describe("invoice totals", () => {
  test("subtotal, PPN 11% and balance", () => {
    expect(invoiceTotals(base)).toEqual({
      subtotal: 985000,
      taxable: 985000,
      tax: 108350,
      total: 1093350,
      paid: 0,
      balance: 1093350,
    });
  });
  test("discount applies before tax and never goes negative", () => {
    expect(invoiceTotals({ ...base, discount: 85000 }).tax).toBe(99000);
    expect(invoiceTotals({ ...base, discount: 5_000_000 }).total).toBe(0);
  });
  test("payments reduce the balance", () => {
    const t = invoiceTotals({
      ...base,
      payments: [{ id: "p", method: "QRIS", amount: 1_000_000, at: "", reference: "r" }],
    });
    expect(t.balance).toBe(93350);
  });
  test("fixture invoice numbers follow INV/YYYY/MM/NNNNN and are unique", () => {
    for (const inv of invoices) {
      expect(inv.number).toMatch(/^INV\/\d{4}\/(0[1-9]|1[0-2])\/\d{5}$/);
    }
    expect(new Set(invoices.map((i) => i.number)).size).toBe(invoices.length);
  });
  test("paid fixtures carry no balance", () => {
    for (const inv of invoices.filter((i) => i.status === "paid")) {
      expect(invoiceTotals(inv).balance).toBe(0);
    }
  });
});
