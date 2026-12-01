import { LuDownload, LuPrinter } from "react-icons/lu";
import {
  formatDate,
  formatIDR,
  INSTITUTION,
  type Invoice,
  invoiceTotals,
  type SupportTicket,
  supportCategories,
} from "../lib/fixtures";
import { useStore } from "../lib/store";
import { Badge, Button, StatusBadge } from "./ui";

/** Printable invoice document shared by the portal and the commerce dashboard. */
export function InvoiceDocument({ invoice }: { invoice: Invoice }) {
  const t = invoiceTotals(invoice);
  const toast = useStore((s) => s.toast);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-lg font-semibold">{INSTITUTION.name}</p>
          <p className="text-xs text-slate-500">
            Alumni Association · Jl. Ganesha No. 10, Bandung · NPWP 01.234.567.8-901.000
          </p>
        </div>
        <div className="text-right">
          <p className="font-mono text-sm font-semibold">{invoice.number}</p>
          <StatusBadge status={invoice.status} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-4 text-sm">
        <div>
          <p className="text-xs uppercase text-slate-500">Billed to</p>
          <p className="font-medium">{invoice.customer}</p>
          <p className="text-slate-500">{invoice.email}</p>
        </div>
        <div className="text-right">
          <p className="text-xs uppercase text-slate-500">Issued / Due</p>
          <p>
            {formatDate(invoice.issuedAt)} → {formatDate(invoice.dueAt)}
          </p>
        </div>
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs uppercase text-slate-500 dark:border-slate-800">
            <th className="py-2">Item</th>
            <th className="text-right">Qty</th>
            <th className="text-right">Unit</th>
            <th className="text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          {invoice.lines.map((l) => (
            <tr
              key={l.productId + l.description}
              className="border-b border-slate-100 dark:border-slate-800/60"
            >
              <td className="py-2">{l.description}</td>
              <td className="text-right">{l.qty}</td>
              <td className="text-right">{formatIDR(l.unitPrice)}</td>
              <td className="text-right">{formatIDR(l.qty * l.unitPrice)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="ml-auto w-64 space-y-1 text-sm">
        {[
          ["Subtotal", t.subtotal],
          ["Discount", -invoice.discount],
          [`PPN ${Math.round(invoice.taxRate * 100)}%`, t.tax],
        ].map(([k, v]) => (
          <div key={k} className="flex justify-between">
            <dt className="text-slate-500">{k}</dt>
            <dd>{formatIDR(v as number)}</dd>
          </div>
        ))}
        <div className="flex justify-between border-t border-slate-200 pt-1 font-semibold dark:border-slate-800">
          <dt>Total</dt>
          <dd>{formatIDR(t.total)}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-slate-500">Paid</dt>
          <dd>{formatIDR(t.paid)}</dd>
        </div>
        <div className="flex justify-between font-semibold">
          <dt>Balance</dt>
          <dd className={t.balance > 0 ? "text-amber-600" : "text-emerald-600"}>{formatIDR(t.balance)}</dd>
        </div>
      </dl>
      {invoice.payments.length > 0 && (
        <div className="text-xs text-slate-500">
          Payments:{" "}
          {invoice.payments.map((p) => `${p.method} ${formatIDR(p.amount)} · ${p.reference}`).join("; ")}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" icon={<LuPrinter />} onClick={() => window.print()}>
          Print
        </Button>
        <Button
          variant="secondary"
          icon={<LuDownload />}
          onClick={() =>
            toast(`Downloading ${invoice.number.replace(/\//g, "-")}.pdf (signed URL, 5 min)`, "info")
          }
        >
          PDF
        </Button>
      </div>
    </div>
  );
}

/** Category badge for a support ticket. */
export function CategoryBadge({ ticket }: { ticket: SupportTicket }) {
  const cat = supportCategories.find((c) => c.id === ticket.categoryId);
  return <Badge tone="slate">{cat?.name ?? ticket.categoryId}</Badge>;
}
