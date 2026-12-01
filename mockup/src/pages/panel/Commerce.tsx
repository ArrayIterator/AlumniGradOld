import { useState } from "react";
import { LuHeartHandshake, LuPlus, LuReceipt } from "react-icons/lu";
import { InvoiceDocument } from "../../components/shared";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Progress,
  Select,
  Stat,
  StatusBadge,
  Table,
  Tabs,
} from "../../components/ui";
import {
  campaigns,
  donations,
  formatDate,
  formatDateTime,
  formatIDR,
  invoices,
  invoiceTotals,
  orders,
  products,
} from "../../lib/fixtures";
import { Link, navigate, type Route } from "../../lib/router";
import { useStore } from "../../lib/store";

/** Commerce: products, orders and invoices. */
export function CommercePage({ route }: { route: Route }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const tab = route.query.get("tab") ?? "products";
  const [open, setOpen] = useState(false);
  const base = `/${slug}/commerce`;
  return (
    <div className="space-y-4">
      <PageHeader
        title="Commerce"
        description="Paid tickets, merchandise and memberships. Invoice numbers: INV/YYYY/MM/NNNNN (gapless per month)."
        actions={
          <Button icon={<LuPlus />} onClick={() => setOpen(true)}>
            {tab === "invoices" ? "New invoice" : "New product"}
          </Button>
        }
      />
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat
          label="Gross (30d)"
          value={formatIDR(invoices.reduce((s, i) => s + invoiceTotals(i).total, 0))}
        />
        <Stat label="Collected" value={formatIDR(invoices.reduce((s, i) => s + invoiceTotals(i).paid, 0))} />
        <Stat
          label="Outstanding"
          value={formatIDR(invoices.reduce((s, i) => s + invoiceTotals(i).balance, 0))}
        />
        <Stat label="Orders" value={orders.length} />
      </div>
      <Tabs
        value={tab}
        items={[
          { id: "products", label: "Products", count: products.length, to: `${base}?tab=products` },
          { id: "orders", label: "Orders", count: orders.length, to: `${base}?tab=orders` },
          { id: "invoices", label: "Invoices", count: invoices.length, to: `${base}?tab=invoices` },
        ]}
      />
      {tab === "products" && (
        <Table
          rows={products}
          rowKey={(p) => p.id}
          columns={[
            {
              key: "n",
              header: "Product",
              cell: (p) => (
                <div className="flex items-center gap-3">
                  <img src={p.image} alt="" className="h-10 w-10 rounded object-cover" />
                  <div>
                    <p className="font-medium">{p.name}</p>
                    <p className="font-mono text-xs text-slate-500">{p.sku}</p>
                  </div>
                </div>
              ),
            },
            { key: "k", header: "Kind", cell: (p) => <Badge>{p.kind.replace("_", " ")}</Badge> },
            { key: "p", header: "Price", cell: (p) => formatIDR(p.price) },
            {
              key: "s",
              header: "Stock",
              cell: (p) =>
                p.stock === null ? "∞" : p.stock === 0 ? <Badge tone="rose">sold out</Badge> : p.stock,
            },
            { key: "st", header: "Status", cell: (p) => <StatusBadge status={p.status} /> },
          ]}
        />
      )}
      {tab === "orders" && (
        <Table
          rows={orders}
          rowKey={(o) => o.id}
          onRowClick={(o) => navigate(`${base}/orders/${o.id}`)}
          columns={[
            { key: "n", header: "Order", cell: (o) => <span className="font-mono text-xs">{o.number}</span> },
            {
              key: "c",
              header: "Customer",
              cell: (o) => (
                <span>
                  {o.customer} <Badge>{o.customerType}</Badge>
                </span>
              ),
            },
            { key: "i", header: "Items", cell: (o) => o.items },
            { key: "t", header: "Total", cell: (o) => formatIDR(o.total) },
            { key: "s", header: "Status", cell: (o) => <StatusBadge status={o.status} /> },
            { key: "d", header: "Date", cell: (o) => formatDate(o.createdAt) },
          ]}
        />
      )}
      {tab === "invoices" && (
        <Table
          rows={invoices}
          rowKey={(i) => i.id}
          onRowClick={(i) => navigate(`${base}/invoices/${i.id}`)}
          columns={[
            {
              key: "n",
              header: "Number",
              cell: (i) => <span className="font-mono text-xs">{i.number}</span>,
            },
            { key: "c", header: "Customer", cell: (i) => i.customer },
            { key: "t", header: "Total", cell: (i) => formatIDR(invoiceTotals(i).total) },
            { key: "b", header: "Balance", cell: (i) => formatIDR(invoiceTotals(i).balance) },
            { key: "s", header: "Status", cell: (i) => <StatusBadge status={i.status} /> },
            { key: "d", header: "Due", cell: (i) => formatDate(i.dueAt) },
          ]}
        />
      )}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={tab === "invoices" ? "New invoice" : "New product"}
        footer={
          <Button
            onClick={() => {
              setOpen(false);
              toast(
                tab === "invoices"
                  ? "Invoice INV/2026/12/00002 created · RPC invoice.create"
                  : "Product saved",
              );
            }}
          >
            Save
          </Button>
        }
      >
        {tab === "invoices" ? (
          <div className="space-y-3">
            <Field label="Customer">
              <Input placeholder="Search member or user…" />
            </Field>
            <Field label="Product">
              <Select>
                {products.map((p) => (
                  <option key={p.id}>
                    {p.name} — {formatIDR(p.price)}
                  </option>
                ))}
              </Select>
            </Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Qty">
                <Input type="number" defaultValue={1} />
              </Field>
              <Field label="Discount (Rp)">
                <Input type="number" defaultValue={0} />
              </Field>
              <Field label="Tax">
                <Select>
                  <option>PPN 11%</option>
                  <option>None</option>
                </Select>
              </Field>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name" className="col-span-2">
              <Input />
            </Field>
            <Field label="SKU">
              <Input />
            </Field>
            <Field label="Kind">
              <Select>
                <option>merchandise</option>
                <option>paid_ticket</option>
                <option>membership</option>
              </Select>
            </Field>
            <Field label="Price (Rp)">
              <Input type="number" />
            </Field>
            <Field label="Stock">
              <Input type="number" placeholder="blank = unlimited" />
            </Field>
          </div>
        )}
      </Modal>
    </div>
  );
}

/** Admin order view with lines, customer and linked invoice. */
export function OrderDetail({ id }: { id: string }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const order = orders.find((o) => o.id === id);
  if (!order)
    return (
      <EmptyState
        icon={<LuReceipt />}
        title="Order not found"
        action={<Button to={`/${slug}/commerce?tab=orders`}>Back</Button>}
      />
    );
  const inv = invoices.find((i) => i.id === order.invoiceId);
  return (
    <div className="space-y-4">
      <Link to={`/${slug}/commerce?tab=orders`} className="text-sm text-brand-600">
        ← Orders
      </Link>
      <PageHeader
        title={order.number}
        description={`${order.customer} · ${order.customerType} · ${formatDate(order.createdAt)}`}
        actions={
          <Button
            variant="outline"
            to={`/${slug}/commerce/invoices/${order.invoiceId}`}
            disabled={inv === undefined}
          >
            View invoice
          </Button>
        }
      />
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label="Items" value={order.items} />
        <Stat label="Total" value={formatIDR(order.total)} />
        <Stat label="Status" value={order.status} />
        <Stat label="Invoice" value={inv?.number ?? "—"} />
      </div>
      {inv && (
        <Card title="Invoice lines">
          <Table
            rows={inv.lines}
            rowKey={(l) => l.productId}
            columns={[
              { key: "d", header: "Description", cell: (l) => l.description },
              { key: "q", header: "Qty", cell: (l) => l.qty },
              { key: "p", header: "Unit price", cell: (l) => formatIDR(l.unitPrice) },
              { key: "t", header: "Line total", cell: (l) => formatIDR(l.qty * l.unitPrice) },
            ]}
          />
        </Card>
      )}
      <Button onClick={() => toast(`Order ${order.number} marked fulfilled · RPC order.fulfill`, "info")}>
        Mark fulfilled
      </Button>
    </div>
  );
}

/** Admin invoice view with payment recording. */
export function InvoiceAdmin({ id }: { id: string }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const inv = invoices.find((i) => i.id === id);
  if (!inv)
    return (
      <EmptyState
        icon={<LuReceipt />}
        title="Invoice not found"
        action={<Button to={`/${slug}/commerce?tab=invoices`}>Back</Button>}
      />
    );
  return (
    <div className="space-y-4">
      <Link to={`/${slug}/commerce?tab=invoices`} className="text-sm text-brand-600">
        ← Invoices
      </Link>
      <Card>
        <InvoiceDocument invoice={inv} />
      </Card>
      <div className="flex gap-2">
        <Button disabled={inv.status === "paid"} onClick={() => toast("Payment recorded · receipt emailed")}>
          Record payment
        </Button>
        <Button variant="outline" onClick={() => toast("Invoice re-sent", "info")}>
          Resend
        </Button>
        <Button
          variant="ghost"
          disabled={inv.status === "paid"}
          onClick={() => toast("Invoice voided · number retained", "warning")}
        >
          Void
        </Button>
      </div>
    </div>
  );
}

/** Scholarship and endowment campaigns with donation ledger. */
export function CampaignsPage() {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Campaigns & giving"
        actions={
          <Button icon={<LuHeartHandshake />} onClick={() => toast("Campaign draft created", "info")}>
            New campaign
          </Button>
        }
      />
      <div className="grid gap-4 md:grid-cols-3">
        {campaigns.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => navigate(`/${slug}/campaigns/${c.id}`)}
            className="text-left"
          >
            <Card className="h-full space-y-2 hover:border-brand-400">
              <div className="flex items-start justify-between gap-2">
                <p className="font-semibold">{c.title}</p>
                <StatusBadge status={c.status} />
              </div>
              <p className="text-2xl font-semibold">{formatIDR(c.raised)}</p>
              <p className="text-xs text-slate-500">
                of {formatIDR(c.goal)} · {c.donors.toLocaleString()} donors · ends {formatDate(c.endsAt)}
              </p>
              <Progress value={Math.min(100, (c.raised / c.goal) * 100)} tone="emerald" />
            </Card>
          </button>
        ))}
      </div>
      <Card title="Recent donations" padded={false}>
        <Table
          rows={donations}
          rowKey={(d) => d.id}
          columns={[
            { key: "d", header: "Donor", cell: (d) => d.donor },
            { key: "c", header: "Campaign", cell: (d) => campaigns.find((c) => c.id === d.campaign)?.title },
            { key: "a", header: "Amount", cell: (d) => formatIDR(d.amount) },
            {
              key: "r",
              header: "Receipt",
              cell: (d) => <span className="font-mono text-xs">{d.receipt}</span>,
            },
            { key: "t", header: "When", cell: (d) => formatDateTime(d.at) },
          ]}
        />
      </Card>
    </div>
  );
}

/** Campaign detail with goal progress and its donation ledger. */
export function CampaignDetail({ id }: { id: string }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const toast = useStore((s) => s.toast);
  const c = campaigns.find((x) => x.id === id);
  if (!c)
    return (
      <EmptyState
        icon={<LuHeartHandshake />}
        title="Campaign not found"
        action={<Button to={`/${slug}/campaigns`}>Back</Button>}
      />
    );
  const rows = donations.filter((d) => d.campaign === c.id);
  return (
    <div className="space-y-4">
      <PageHeader
        title={c.title}
        description={`Ends ${formatDate(c.endsAt)} · ${c.donors.toLocaleString()} donors`}
        actions={
          <Button icon={<LuHeartHandshake />} onClick={() => toast("Donation link copied", "info")}>
            Share donation link
          </Button>
        }
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Raised" value={formatIDR(c.raised)} />
        <Stat label="Goal" value={formatIDR(c.goal)} />
        <Stat label="Progress" value={`${Math.min(100, Math.round((c.raised / c.goal) * 100))}%`} />
      </div>
      <Progress value={Math.min(100, (c.raised / c.goal) * 100)} tone="emerald" />
      <Card title="Donations" padded={false}>
        <Table
          rows={rows}
          rowKey={(d) => d.id}
          columns={[
            { key: "d", header: "Donor", cell: (d) => d.donor },
            { key: "a", header: "Amount", cell: (d) => formatIDR(d.amount) },
            {
              key: "r",
              header: "Receipt",
              cell: (d) => <span className="font-mono text-xs">{d.receipt}</span>,
            },
            { key: "t", header: "When", cell: (d) => formatDateTime(d.at) },
          ]}
        />
      </Card>
      <Button variant="ghost" onClick={() => navigate(`/${slug}/campaigns`)}>
        ← Back to campaigns
      </Button>
    </div>
  );
}
