import Quill from "quill";
import "quill/dist/quill.snow.css";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  LuCopy,
  LuEye,
  LuFileText,
  LuImagePlus,
  LuLink,
  LuMail,
  LuPlus,
  LuSave,
  LuSend,
  LuTrash2,
  LuUpload,
} from "react-icons/lu";
import { MediaPicker } from "../../components/MediaPicker";
import {
  Badge,
  Button,
  Callout,
  Card,
  ConfirmModal,
  Drawer,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Pagination,
  Progress,
  paginate,
  Select,
  StatusBadge,
  Switch,
  Table,
  Tabs,
  Textarea,
} from "../../components/ui";
import {
  type Article,
  currentUser,
  formatBytes,
  formatDate,
  formatDateTime,
  type MediaItem,
  newsletterCampaigns,
} from "../../lib/fixtures";
import { navigate, type Route } from "../../lib/router";
import { useStore } from "../../lib/store";

const TYPE_LABEL: Record<Article["type"], string> = {
  post: "Articles",
  page: "Pages",
  announcement: "Announcements",
};
const TYPE_PATH: Record<Article["type"], string> = {
  post: "articles",
  page: "pages",
  announcement: "announcements",
};

/** Article/page/announcement list with status tabs and search. */
export function ContentList({ type, route }: { type: Article["type"]; route: Route }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const articles = useStore((s) => s.articles).filter((a) => a.type === type);
  const status = route.query.get("status") ?? "all";
  const [q, setQ] = useState("");
  const statuses = ["all", "published", "draft", "pending_review", "scheduled", "trash"];
  const filtered = articles.filter(
    (a) =>
      (status === "all" ? a.status !== "trash" : a.status === status) &&
      a.title.toLowerCase().includes(q.toLowerCase()),
  );
  const page = Number(route.query.get("page") ?? 1);
  const paged = paginate(filtered, page, 10);
  const rows = paged.items;
  const base = `/${slug}/${TYPE_PATH[type]}`;
  const goPage = (p: number) => {
    const params = new URLSearchParams(route.query);
    params.set("page", String(p));
    navigate(`${base}?${params.toString()}`);
  };
  return (
    <div className="space-y-4">
      <PageHeader
        title={TYPE_LABEL[type]}
        description={type === "announcement" ? "Targeted by cohort, major or audience segment." : undefined}
        actions={
          <Button icon={<LuPlus />} to={`/${slug}/articles/new?type=${type}`}>
            New {type}
          </Button>
        }
      />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Tabs
          value={status}
          items={statuses.map((s) => ({
            id: s,
            label: s.replace("_", " "),
            count:
              s === "all"
                ? articles.filter((a) => a.status !== "trash").length
                : articles.filter((a) => a.status === s).length,
            to: `${base}?status=${s}`,
          }))}
        />
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search titles…"
          className="h-9 w-60"
        />
      </div>
      <Table
        rows={rows}
        rowKey={(a) => a.id}
        onRowClick={(a) => navigate(`/${slug}/articles/${a.id}`)}
        empty={
          <EmptyState
            icon={<LuFileText />}
            title="Nothing here yet"
            action={<Button to={`/${slug}/articles/new?type=${type}`}>Create one</Button>}
          />
        }
        columns={[
          {
            key: "t",
            header: "Title",
            cell: (a) => (
              <div>
                <p className="font-medium">{a.title}</p>
                <p className="font-mono text-xs text-slate-500">
                  /{type === "announcement" ? "announcements" : type}/{a.slug}
                </p>
              </div>
            ),
          },
          {
            key: "a",
            header: type === "announcement" ? "Audience" : "Author",
            cell: (a) => (type === "announcement" ? <Badge tone="violet">{a.audience}</Badge> : a.author),
          },
          { key: "c", header: "Category", cell: (a) => a.category },
          { key: "s", header: "Status", cell: (a) => <StatusBadge status={a.status} /> },
          { key: "v", header: "Views", cell: (a) => a.views.toLocaleString(), className: "text-right" },
          { key: "u", header: "Updated", cell: (a) => formatDate(a.updatedAt) },
        ]}
      />
      <Pagination page={paged.page} pages={paged.pages} onPage={goPage} />
    </div>
  );
}

function QuillEditor({
  value,
  onChange,
  onRequestImage,
}: {
  value: string;
  onChange: (html: string) => void;
  onRequestImage: (insert: (url: string, alt: string) => void) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const quill = useRef<Quill | null>(null);
  const cb = useRef({ onChange, onRequestImage });
  cb.current = { onChange, onRequestImage };
  useEffect(() => {
    if (!host.current || quill.current) return;
    const q = new Quill(host.current, {
      theme: "snow",
      modules: {
        toolbar: {
          container: [
            [{ header: [2, 3, false] }],
            ["bold", "italic", "underline", "link"],
            [{ list: "ordered" }, { list: "bullet" }],
            ["blockquote", "code-block"],
            ["image"],
            ["clean"],
          ],
          handlers: {
            image: () =>
              cb.current.onRequestImage((url, alt) => {
                const range = q.getSelection(true);
                q.insertEmbed(range.index, "image", url, "user");
                q.formatText(range.index, 1, "alt", alt);
              }),
          },
        },
      },
    });
    q.clipboard.dangerouslyPasteHTML(value);
    q.on("text-change", () => cb.current.onChange(q.root.innerHTML));
    quill.current = q;
  }, [value]);
  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-800">
      <div ref={host} className="min-h-[360px]" />
    </div>
  );
}

/** Article editor: Quill body, media picker, SEO, scheduling and targeting. */
export function ArticleEditor({ id, route }: { id: string; route: Route }) {
  const slug = useStore((s) => s.settings.panelSlug);
  const site = useStore((s) => s.settings.siteUrl);
  const existing = useStore((s) => s.articles.find((a) => a.id === id));
  const save = useStore((s) => s.saveArticle);
  const toast = useStore((s) => s.toast);
  const initial = useMemo<Article>(
    () =>
      existing ?? {
        id: `art_${Date.now().toString(36)}`,
        type: (route.query.get("type") as Article["type"]) ?? "post",
        title: "",
        slug: "",
        excerpt: "",
        body: "<p></p>",
        status: "draft",
        author: currentUser.name,
        category: "Community",
        tags: [],
        cover: "",
        updatedAt: new Date().toISOString(),
        publishedAt: null,
        views: 0,
        seo: { title: "", description: "", canonical: "", noindex: false },
      },
    [existing, route.query],
  );
  const [a, setA] = useState<Article>(initial);
  const [tab, setTab] = useState("content");
  const [picker, setPicker] = useState<null | ((m: MediaItem) => void)>(null);
  const [preview, setPreview] = useState(false);
  const [trash, setTrash] = useState(false);
  const set = (patch: Partial<Article>) => setA((x) => ({ ...x, ...patch }));
  const persist = (status: Article["status"], msg: string) => {
    const body = a.body.replace(/src="data:[^"]+"/g, 'src=""');
    save({
      ...a,
      body,
      status,
      slug:
        a.slug ||
        a.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/(^-|-$)/g, ""),
      updatedAt: new Date().toISOString(),
      publishedAt: status === "published" ? new Date().toISOString() : a.publishedAt,
    });
    toast(msg);
    navigate(`/${slug}/${TYPE_PATH[a.type]}`);
  };
  const path = `/${a.type === "announcement" ? "announcements" : a.type}/${a.slug || "…"}`;
  return (
    <div className="space-y-4">
      <PageHeader
        title={existing ? `Edit ${a.type}` : `New ${a.type}`}
        description={<span className="font-mono">{path}</span>}
        actions={
          <>
            {existing && (
              <Button variant="ghost" icon={<LuTrash2 />} onClick={() => setTrash(true)}>
                Trash
              </Button>
            )}
            <Button variant="outline" icon={<LuEye />} onClick={() => setPreview(true)}>
              Preview
            </Button>
            <Button
              variant="secondary"
              icon={<LuSave />}
              onClick={() => persist("draft", "Draft saved · RPC article.save")}
            >
              Save draft
            </Button>
            <Button icon={<LuSend />} disabled={!a.title} onClick={() => persist("published", "Published")}>
              Publish
            </Button>
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="space-y-3">
          <Input
            value={a.title}
            onChange={(e) => set({ title: e.target.value })}
            placeholder="Title"
            className="h-12 text-lg font-semibold"
          />
          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { id: "content", label: "Content" },
              { id: "seo", label: "SEO & social" },
            ]}
          />
          {tab === "content" ? (
            <QuillEditor
              value={initial.body}
              onChange={(body) => set({ body })}
              onRequestImage={(insert) =>
                setPicker(() => (m: MediaItem) => insert(`/attachments/${m.path}`, m.altText))
              }
            />
          ) : (
            <Card className="space-y-3">
              <Field label="SEO title" hint={`${(a.seo.title || a.title).length}/60`}>
                <Input
                  value={a.seo.title}
                  placeholder={a.title}
                  onChange={(e) => set({ seo: { ...a.seo, title: e.target.value } })}
                />
              </Field>
              <Field label="Meta description" hint={`${a.seo.description.length}/160`}>
                <Textarea
                  rows={3}
                  value={a.seo.description}
                  onChange={(e) => set({ seo: { ...a.seo, description: e.target.value } })}
                />
              </Field>
              <Field label="Canonical URL">
                <Input
                  value={a.seo.canonical}
                  placeholder={`${site}${path}`}
                  onChange={(e) => set({ seo: { ...a.seo, canonical: e.target.value } })}
                />
              </Field>
              <Switch
                checked={a.seo.noindex}
                onChange={(noindex) => set({ seo: { ...a.seo, noindex } })}
                label="noindex"
                description="Exclude from sitemap and search engines."
              />
              <div className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
                <p className="text-xs text-slate-500">
                  {site}
                  {path}
                </p>
                <p className="text-base text-blue-700 dark:text-blue-400">
                  {a.seo.title || a.title || "Untitled"}
                </p>
                <p className="text-sm text-slate-600 dark:text-slate-400">{a.seo.description || a.excerpt}</p>
              </div>
            </Card>
          )}
        </div>
        <div className="space-y-4">
          <Card title="Publish">
            <div className="space-y-3 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-500">Status</span>
                <StatusBadge status={a.status} />
              </div>
              <Field label="Type">
                <Select value={a.type} onChange={(e) => set({ type: e.target.value as Article["type"] })}>
                  <option value="post">Post</option>
                  <option value="page">Page</option>
                  <option value="announcement">Announcement</option>
                </Select>
              </Field>
              <Field label="Slug">
                <Input
                  value={a.slug}
                  onChange={(e) => set({ slug: e.target.value })}
                  placeholder="auto from title"
                />
              </Field>
              <Field label="Schedule">
                <Input
                  type="datetime-local"
                  onChange={(e) => e.target.value && set({ status: "scheduled" })}
                />
              </Field>
              <Button
                variant="outline"
                className="w-full"
                onClick={() => persist("pending_review", "Submitted for review")}
              >
                Submit for review
              </Button>
            </div>
          </Card>
          <Card title="Featured image">
            {a.cover ? (
              <img src={a.cover} alt="" className="mb-2 aspect-video w-full rounded-lg object-cover" />
            ) : (
              <div className="mb-2 flex aspect-video items-center justify-center rounded-lg border border-dashed border-slate-300 text-xs text-slate-400 dark:border-slate-700">
                None
              </div>
            )}
            <Button
              variant="outline"
              size="sm"
              icon={<LuImagePlus />}
              onClick={() => setPicker(() => (m: MediaItem) => set({ cover: m.url }))}
            >
              Choose image
            </Button>
          </Card>
          <Card title="Taxonomy">
            <Field label="Category">
              <Select value={a.category} onChange={(e) => set({ category: e.target.value })}>
                {["Community", "Careers", "Giving", "Campus", "Stories", "Pages", "Announcements"].map(
                  (c) => (
                    <option key={c}>{c}</option>
                  ),
                )}
              </Select>
            </Field>
            <Field label="Tags" className="mt-3">
              <Input
                value={a.tags.join(", ")}
                onChange={(e) =>
                  set({
                    tags: e.target.value
                      .split(",")
                      .map((t) => t.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Field>
          </Card>
          {a.type === "announcement" && (
            <Card title="Targeting">
              <Field label="Audience">
                <Select
                  value={a.audience ?? "All members"}
                  onChange={(e) => set({ audience: e.target.value })}
                >
                  {[
                    "All members",
                    "Alumni",
                    "Cohort 2014 · Computer Science",
                    "Cohort 2016",
                    "Donors",
                    "Chapter: Singapore",
                  ].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </Select>
              </Field>
              <p className="mt-2 text-xs text-slate-500">
                Estimated reach: 4,120 recipients · also sent by email digest.
              </p>
            </Card>
          )}
        </div>
      </div>
      <MediaPicker open={!!picker} onClose={() => setPicker(null)} onPick={(m) => picker?.(m)} />
      <Modal
        open={preview}
        onClose={() => setPreview(false)}
        size="lg"
        title={a.title || "Untitled"}
        description={`Rendered via ${a.type}.hbs → singular.hbs`}
      >
        <article
          className="prose-preview space-y-3 text-sm leading-relaxed"
          dangerouslySetInnerHTML={{ __html: a.body }}
        />
      </Modal>
      <ConfirmModal
        open={trash}
        onClose={() => setTrash(false)}
        danger
        confirmLabel="Move to trash"
        title="Move to trash?"
        onConfirm={() => persist("trash", "Moved to trash")}
      >
        It can be restored for 30 days.
      </ConfirmModal>
    </div>
  );
}

/** Media library with chunked-upload simulation and signed URL generation. */
export function MediaLibrary() {
  const media = useStore((s) => s.media);
  const add = useStore((s) => s.addMedia);
  const update = useStore((s) => s.updateMedia);
  const remove = useStore((s) => s.removeMedia);
  const settings = useStore((s) => s.settings);
  const toast = useStore((s) => s.toast);
  const [filter, setFilter] = useState("all");
  const [sel, setSel] = useState<string | null>(null);
  const [upload, setUpload] = useState<{ name: string; size: number; chunk: number; total: number } | null>(
    null,
  );
  const [del, setDel] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const item = media.find((m) => m.id === sel);
  const rows = media.filter(
    (m) => filter === "all" || m.mediaType === filter || (filter === "priv" && !m.isPub),
  );

  const startUpload = (file: File) => {
    const total = Math.max(1, Math.ceil(file.size / (settings.chunkSizeKb * 1024)));
    if (file.size > settings.maxFileSizeMb * 1048576) {
      toast(`Rejected: exceeds ${settings.maxFileSizeMb} MB limit`, "danger");
      return;
    }
    let chunk = 0;
    setUpload({ name: file.name, size: file.size, chunk, total });
    const timer = setInterval(() => {
      chunk += 1;
      setUpload({ name: file.name, size: file.size, chunk, total });
      if (chunk >= total) {
        clearInterval(timer);
        const isImg = file.type.startsWith("image/");
        const id = `0193b${Date.now().toString(16).slice(-4)}-7c2e-7000-9f00-${Date.now().toString(16).padStart(12, "0")}`;
        const now = new Date();
        const d = `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}`;
        const mediaType = isImg ? "images" : "documents";
        add({
          id,
          name: file.name,
          altText: "",
          path: `pub/${d}/${mediaType}/${id}.${file.name.split(".").pop()}`,
          mediaType,
          uploadContext: isImg ? "article" : "document",
          isPub: true,
          mimeType: file.type || "application/octet-stream",
          size: file.size,
          uploader: currentUser.name,
          createdAt: now.toISOString(),
          url: isImg ? URL.createObjectURL(file) : (media[4]?.url ?? ""),
          variants: null,
        });
        setUpload(null);
        toast(`Uploaded ${file.name} · ${total} chunk(s) · SHA-256 verified · MIME sniffed`);
      }
    }, 350);
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Media library"
        description={`storage/uploads/<pub|priv>/YYYY/MM/DD/<type>/<uuidv7>.<ext> · ${settings.chunkSizeKb} KB chunks · max ${settings.maxFileSizeMb} MB`}
        actions={
          <>
            <input
              ref={fileRef}
              type="file"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) startUpload(f);
                e.target.value = "";
              }}
            />
            <Button icon={<LuUpload />} onClick={() => fileRef.current?.click()}>
              Upload
            </Button>
          </>
        }
      />
      {upload && (
        <Card>
          <div className="mb-2 flex justify-between text-sm">
            <span>
              {upload.name} · {formatBytes(upload.size)}
            </span>
            <span className="font-mono text-xs">
              chunk {upload.chunk}/{upload.total}
            </span>
          </div>
          <Progress value={(upload.chunk / upload.total) * 100} />
        </Card>
      )}
      <Tabs
        value={filter}
        onChange={setFilter}
        items={[
          { id: "all", label: "All", count: media.length },
          { id: "images", label: "Images" },
          { id: "documents", label: "Documents" },
          { id: "attachments", label: "Attachments" },
          { id: "priv", label: "Private" },
        ]}
      />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {rows.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setSel(m.id)}
            className="overflow-hidden rounded-xl border border-slate-200 bg-white text-left hover:border-brand-400 dark:border-slate-800 dark:bg-slate-900"
          >
            <img src={m.url} alt={m.altText} className="aspect-[4/3] w-full object-cover" />
            <div className="space-y-1 p-2">
              <p className="truncate text-xs font-medium">{m.name}</p>
              <div className="flex gap-1">
                <Badge tone={m.isPub ? "emerald" : "amber"}>{m.isPub ? "public" : "private"}</Badge>
                <Badge>{formatBytes(m.size)}</Badge>
              </div>
            </div>
          </button>
        ))}
      </div>
      <Drawer
        open={!!item}
        onClose={() => setSel(null)}
        title={item?.name ?? ""}
        footer={
          <Button variant="danger" icon={<LuTrash2 />} onClick={() => setDel(true)}>
            Delete
          </Button>
        }
      >
        {item && (
          <div className="space-y-4 text-sm">
            <img src={item.url} alt={item.altText} className="w-full rounded-lg" />
            <dl className="grid grid-cols-3 gap-y-1.5 text-xs">
              <dt className="text-slate-500">MIME</dt>
              <dd className="col-span-2 font-mono">{item.mimeType}</dd>
              <dt className="text-slate-500">Size</dt>
              <dd className="col-span-2">{formatBytes(item.size)}</dd>
              <dt className="text-slate-500">Path</dt>
              <dd className="col-span-2 break-all font-mono">{item.path}</dd>
              <dt className="text-slate-500">Uploaded</dt>
              <dd className="col-span-2">
                {item.uploader} · {formatDateTime(item.createdAt)}
              </dd>
              {item.variants && (
                <>
                  <dt className="text-slate-500">Variants</dt>
                  <dd className="col-span-2">{Object.keys(item.variants).join(", ")}</dd>
                </>
              )}
            </dl>
            <Field label="Alt text">
              <Input value={item.altText} onChange={(e) => update(item.id, { altText: e.target.value })} />
            </Field>
            <Switch
              checked={item.isPub}
              onChange={(isPub) => update(item.id, { isPub })}
              label="Publicly accessible"
              description="Public files are served directly. Private files need a signed, expiring URL."
            />
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                icon={<LuCopy />}
                onClick={() => {
                  void navigator.clipboard?.writeText(`${settings.siteUrl}/attachments/${item.path}`);
                  toast("URL copied", "info");
                }}
              >
                Copy URL
              </Button>
              {!item.isPub && (
                <Button
                  size="sm"
                  variant="outline"
                  icon={<LuLink />}
                  onClick={() =>
                    toast(
                      `Signed: /attachments/${item.path.slice(0, 20)}…?expires=${Math.floor(Date.now() / 1000) + 300}&sig=9f2c…`,
                      "info",
                    )
                  }
                >
                  Signed URL (5 min)
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  toast(
                    `Content-Disposition: attachment; filename="${item.name.replace(/[^\w.-]/g, "_")}"`,
                    "info",
                  )
                }
              >
                ?download=1
              </Button>
            </div>
          </div>
        )}
      </Drawer>
      <ConfirmModal
        open={del}
        onClose={() => setDel(false)}
        danger
        confirmLabel="Delete file"
        title="Delete this file?"
        onConfirm={() => {
          if (item) remove(item.id);
          setDel(false);
          setSel(null);
          toast("File deleted");
        }}
      >
        Articles referencing it will show a broken attachment.
      </ConfirmModal>
    </div>
  );
}

/** Newsletter campaigns with segment builder. */
export function Newsletter() {
  const toast = useStore((s) => s.toast);
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-4">
      <PageHeader
        title="Newsletter"
        description="Sent through the active outbound email provider."
        actions={
          <Button icon={<LuMail />} onClick={() => setOpen(true)}>
            New campaign
          </Button>
        }
      />
      <Table
        rows={newsletterCampaigns}
        rowKey={(n) => n.id}
        columns={[
          { key: "s", header: "Subject", cell: (n) => n.subject },
          { key: "seg", header: "Segment", cell: (n) => <Badge tone="violet">{n.segment}</Badge> },
          { key: "st", header: "Status", cell: (n) => <StatusBadge status={n.status} /> },
          { key: "r", header: "Recipients", cell: (n) => n.recipients.toLocaleString() },
          {
            key: "o",
            header: "Open / click",
            cell: (n) =>
              n.openRate === null
                ? "—"
                : `${Math.round(n.openRate * 100)}% / ${Math.round((n.clickRate ?? 0) * 100)}%`,
          },
        ]}
      />
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="New campaign"
        footer={
          <>
            <Button variant="ghost" onClick={() => toast("Test email sent to you", "info")}>
              Send test
            </Button>
            <Button
              onClick={() => {
                setOpen(false);
                toast("Campaign scheduled");
              }}
            >
              Schedule
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Subject">
            <Input defaultValue="January Alumni Digest" />
          </Field>
          <Field label="Segment">
            <Select>
              <option>All alumni (41,230)</option>
              <option>Cohorts 2010–2020 (18,200)</option>
              <option>Donors (3,120)</option>
            </Select>
          </Field>
          <Callout tone="info">Unsubscribe link and List-Unsubscribe header are added automatically.</Callout>
        </div>
      </Modal>
    </div>
  );
}
