/**
 * Deterministic mock fixtures powering every screen of the Phase 0 mockup.
 * Shapes mirror the DDL in `migrations/0001_baseline.sql` so Phase 1 RPC
 * responses can replace them one-for-one.
 */

/** Small seeded PRNG (mulberry32) so generated rows are stable across reloads. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261201);
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
const isoDaysAgo = (d: number, h = 9) =>
  new Date(Date.UTC(2026, 10, 30 - d, h, Math.floor(rand() * 60))).toISOString();
const isoDaysAhead = (d: number, h = 9) => new Date(Date.UTC(2026, 11, 1 + d, h, 0)).toISOString();

export const INSTITUTION = {
  name: "Nusantara Institute of Technology",
  short: "NIT",
  tagline: "Connecting 48,000 alumni across 62 countries",
  siteUrl: "https://alumni.nit.ac.id",
};

export type AccountStatus = "active" | "pending" | "suspended" | "banned" | "archived" | "trash";

/** Gradient SVG placeholder used for media thumbnails and covers. */
export function placeholder(seed: number, label = ""): string {
  const hues = [222, 262, 190, 152, 28, 340, 205, 45];
  const h = hues[seed % hues.length] ?? 222;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='640' height='400'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='hsl(${h},70%,55%)'/><stop offset='1' stop-color='hsl(${(h + 40) % 360},70%,35%)'/></linearGradient></defs><rect width='640' height='400' fill='url(#g)'/><circle cx='520' cy='80' r='120' fill='white' opacity='.08'/><circle cx='90' cy='360' r='160' fill='white' opacity='.06'/><text x='32' y='368' font-family='system-ui' font-size='28' fill='white' opacity='.85'>${label}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg).replace(/'/g, "%27")}`;
}

export interface InternalUser {
  id: string;
  name: string;
  email: string;
  role: string;
  status: AccountStatus;
  cohort: number;
  major: string;
  company: string;
  city: string;
  country: string;
  verified: boolean;
  mfa: boolean;
  connections: string[];
  lastSeen: string;
}

const first = [
  "Aditya",
  "Sari",
  "Budi",
  "Dewi",
  "Rizky",
  "Putri",
  "Fajar",
  "Nadia",
  "Hendra",
  "Ayu",
  "Kevin",
  "Laras",
  "Michael",
  "Intan",
  "Yusuf",
  "Clara",
];
const last = [
  "Pratama",
  "Wulandari",
  "Santoso",
  "Kusuma",
  "Hidayat",
  "Lestari",
  "Nugroho",
  "Permata",
  "Wijaya",
  "Halim",
  "Tan",
  "Siregar",
];
const majors = [
  "Computer Science",
  "Electrical Eng.",
  "Civil Eng.",
  "Industrial Eng.",
  "Architecture",
  "Chemical Eng.",
  "Mathematics",
  "Business Mgmt.",
];
const companies = [
  "Gojek",
  "Tokopedia",
  "Bank Mandiri",
  "Pertamina",
  "Google",
  "Shopee",
  "Telkom",
  "Grab",
  "Unilever",
  "Self-employed",
];
const cities: [string, string][] = [
  ["Jakarta", "ID"],
  ["Bandung", "ID"],
  ["Surabaya", "ID"],
  ["Singapore", "SG"],
  ["Tokyo", "JP"],
  ["Berlin", "DE"],
  ["Sydney", "AU"],
  ["San Francisco", "US"],
];
const roles = ["superadmin", "admin", "editor", "author", "contributor", "user"];
const statuses: AccountStatus[] = [
  "active",
  "active",
  "active",
  "active",
  "pending",
  "suspended",
  "archived",
];

export const users: InternalUser[] = Array.from({ length: 24 }, (_, i) => {
  const name = `${first[i % first.length]} ${last[(i * 5) % last.length]}`;
  const [city, country] = pick(cities);
  return {
    id: `usr_${(1000 + i).toString(36)}`,
    name,
    email: `${name.toLowerCase().replace(/\s+/g, ".")}@alumni.nit.ac.id`,
    role: i === 0 ? "superadmin" : i < 3 ? "admin" : i < 6 ? (roles[i - 1] as string) : "user",
    status: i < 3 ? "active" : pick(statuses),
    cohort: 2004 + ((i * 3) % 21),
    major: pick(majors),
    company: pick(companies),
    city,
    country,
    verified: rand() > 0.2,
    mfa: i < 4 || rand() > 0.6,
    connections: ["google", "linkedin", "github", "microsoft"].filter(() => rand() > 0.6),
    lastSeen: isoDaysAgo(Math.floor(rand() * 20)),
  };
});

export const currentUser = users[0] as InternalUser;

export interface ExternalMember {
  id: string;
  name: string;
  email: string;
  memberType: "external";
  status: AccountStatus;
  organization: string;
  provider: "password" | "google" | "linkedin" | "github" | "microsoft";
  tickets: number;
  orders: number;
  createdAt: string;
}

const orgs = [
  "PT Astra",
  "Universitas Indonesia",
  "Freelance",
  "BRIN",
  "Kominfo",
  "Startup Lab",
  "High School Teacher",
  "Parent",
];
export const members: ExternalMember[] = Array.from({ length: 16 }, (_, i) => {
  const name = `${first[(i + 7) % first.length]} ${last[(i * 3 + 2) % last.length]}`;
  return {
    id: `mem_${(5000 + i).toString(36)}`,
    name,
    email: `${name.toLowerCase().replace(/\s+/g, "_")}@mail.com`,
    memberType: "external",
    status: i === 3 ? "pending" : i === 9 ? "suspended" : "active",
    organization: pick(orgs),
    provider: pick(["password", "google", "google", "linkedin", "github", "microsoft"] as const),
    tickets: Math.floor(rand() * 4),
    orders: Math.floor(rand() * 3),
    createdAt: isoDaysAgo(Math.floor(rand() * 200)),
  };
});

export const currentMember = members[0] as ExternalMember;

export type ArticleStatus = "draft" | "pending_review" | "published" | "scheduled" | "trash";
export interface Article {
  id: string;
  type: "post" | "page" | "announcement";
  title: string;
  slug: string;
  excerpt: string;
  body: string;
  status: ArticleStatus;
  author: string;
  category: string;
  tags: string[];
  audience?: string;
  cover: string;
  updatedAt: string;
  publishedAt: string | null;
  views: number;
  seo: { title: string; description: string; canonical: string; noindex: boolean };
}

const lorem =
  "<p>Our alumni community continues to grow across industries and continents. This year we welcomed more than 3,400 graduates into the network, and launched new chapters in Singapore, Tokyo and Berlin.</p><h2>What this means for you</h2><p>Chapters host quarterly meetups, mentorship circles, and career clinics. Members can register for events directly from the portal and receive QR tickets instantly.</p><blockquote>“The network opened doors I didn't know existed.” — Class of 2012</blockquote><p>Read on to see how you can get involved, volunteer as a mentor, or support the scholarship endowment.</p>";

function article(
  i: number,
  type: Article["type"],
  title: string,
  status: ArticleStatus,
  category: string,
  tags: string[],
  audience?: string,
): Article {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
  const base: Article = {
    id: `art_${(200 + i).toString(36)}`,
    type,
    title,
    slug,
    excerpt: "Highlights, stories and opportunities from across the Nusantara alumni network.",
    body: lorem,
    status,
    author: (users[i % 6] as InternalUser).name,
    category,
    tags,
    cover: placeholder(i, ""),
    updatedAt: isoDaysAgo(i * 2),
    publishedAt: status === "published" ? isoDaysAgo(i * 2 + 1) : null,
    views: status === "published" ? 400 + Math.floor(rand() * 9000) : 0,
    seo: {
      title: `${title} — NIT Alumni`,
      description: "Stories and opportunities from the NIT alumni network.",
      canonical: `/post/${slug}`,
      noindex: false,
    },
  };
  return audience ? { ...base, audience } : base;
}

export const articles: Article[] = [
  article(1, "post", "Class of 2016 Reunion Recap: 10 Years of Impact", "published", "Community", [
    "reunion",
    "2016",
  ]),
  article(2, "post", "How Alumni Mentors Shaped the 2026 Hackathon Winners", "published", "Careers", [
    "mentorship",
    "hackathon",
  ]),
  article(3, "post", "Scholarship Endowment Crosses Rp 12 Billion", "published", "Giving", ["endowment"]),
  article(4, "post", "Inside the New Engineering Innovation Hub", "pending_review", "Campus", [
    "campus",
    "research",
  ]),
  article(5, "post", "Alumni Spotlight: Building Climate Tech in Jakarta", "draft", "Stories", [
    "spotlight",
    "climate",
  ]),
  article(6, "post", "Five Career Lessons From Our 2008 Graduates", "published", "Careers", ["careers"]),
  article(7, "post", "Global Chapter Leaders Summit — Call for Hosts", "scheduled", "Community", [
    "chapters",
  ]),
  article(8, "page", "About the Alumni Association", "published", "Pages", []),
  article(9, "page", "Code of Conduct", "published", "Pages", []),
  article(10, "page", "Privacy Policy", "published", "Pages", []),
  article(
    11,
    "announcement",
    "Homecoming 2026 Registration Is Open",
    "published",
    "Announcements",
    [],
    "All members",
  ),
  article(12, "announcement", "Transcript Requests Move Online", "published", "Announcements", [], "Alumni"),
  article(
    13,
    "announcement",
    "Computer Science Cohort 2014 Meetup",
    "published",
    "Announcements",
    [],
    "Cohort 2014 · Computer Science",
  ),
  article(14, "announcement", "Library Access for Alumni Extended", "draft", "Announcements", [], "Alumni"),
];

export interface MediaItem {
  id: string;
  name: string;
  altText: string;
  path: string;
  mediaType: "images" | "documents" | "attachments";
  uploadContext: "article" | "certificate" | "attachment" | "document";
  isPub: boolean;
  mimeType: string;
  size: number;
  uploader: string;
  createdAt: string;
  url: string;
  variants: Record<string, string> | null;
  width?: number;
  height?: number;
}

const mediaNames: [string, MediaItem["mediaType"], MediaItem["uploadContext"], string, boolean][] = [
  ["reunion-2016-stage.jpg", "images", "article", "image/jpeg", true],
  ["innovation-hub-render.png", "images", "article", "image/png", true],
  ["certificate-template-a4.png", "images", "certificate", "image/png", false],
  ["homecoming-poster.webp", "images", "article", "image/webp", true],
  ["endowment-report-2026.pdf", "documents", "document", "application/pdf", true],
  ["board-minutes-nov.pdf", "documents", "document", "application/pdf", false],
  ["hackathon-winners.jpg", "images", "article", "image/jpeg", true],
  ["speaker-kit.zip", "attachments", "attachment", "application/zip", false],
  ["campus-aerial.jpg", "images", "article", "image/jpeg", true],
  ["id-card-template.png", "images", "certificate", "image/png", false],
  ["sponsorship-deck.pdf", "documents", "document", "application/pdf", false],
  ["chapter-leaders.jpg", "images", "article", "image/jpeg", true],
];

export const media: MediaItem[] = mediaNames.map(([name, mediaType, uploadContext, mimeType, isPub], i) => {
  const id = `0193a${(0x1f00 + i).toString(16)}-7c2e-7${i}a1-9f00-0b${(i * 7919).toString(16).padStart(10, "0")}`;
  const ext = name.split(".").pop() ?? "bin";
  const day = String(10 + (i % 18)).padStart(2, "0");
  const path = `${isPub ? "pub" : "priv"}/2026/11/${day}/${mediaType}/${id}.${ext}`;
  const base: MediaItem = {
    id,
    name,
    altText: mediaType === "images" ? name.replace(/[-.]/g, " ").replace(/ (jpg|png|webp)$/, "") : "",
    path,
    mediaType,
    uploadContext,
    isPub,
    mimeType,
    size: Math.floor(80_000 + rand() * 4_800_000),
    uploader: (users[i % 5] as InternalUser).name,
    createdAt: isoDaysAgo(i * 3),
    url: placeholder(i, mediaType === "images" ? "" : ext.toUpperCase()),
    variants:
      uploadContext === "article"
        ? { thumb: `${path}?variant=thumb`, medium: `${path}?variant=medium` }
        : null,
  };
  return mediaType === "images" ? { ...base, width: 2400, height: 1500 } : base;
});

export interface Agenda {
  id: string;
  title: string;
  kind: "academic" | "institutional" | "organizational";
  start: string;
  end: string;
  location: string;
  visibility: "public" | "alumni" | "members";
  recurrence: string | null;
}

export const agendas: Agenda[] = [
  ["Senate Plenary Session", "institutional", 2, 10, "Rectorate Hall", "alumni", null],
  ["Semester Final Exams", "academic", 5, 8, "All Faculties", "public", null],
  [
    "Alumni Board Monthly Sync",
    "organizational",
    8,
    19,
    "Online · Zoom",
    "alumni",
    "Monthly on the 2nd Tuesday",
  ],
  ["Graduation Ceremony Rehearsal", "academic", 11, 9, "Grand Auditorium", "public", null],
  ["Winter Graduation Ceremony", "academic", 12, 8, "Grand Auditorium", "public", null],
  [
    "Chapter Leaders Office Hours",
    "organizational",
    15,
    16,
    "Online · Meet",
    "members",
    "Weekly on Thursday",
  ],
  ["Library Holiday Closure", "institutional", 22, 0, "Central Library", "public", null],
  ["New Year Campus Closure", "institutional", 30, 0, "Campus-wide", "public", null],
  ["Career Fair Planning Committee", "organizational", 3, 14, "Career Center R.204", "alumni", null],
  ["Research Grant Deadline", "academic", 18, 23, "Research Office", "alumni", null],
].map(([title, kind, d, h, location, visibility, recurrence], i) => ({
  id: `agd_${i + 1}`,
  title: title as string,
  kind: kind as Agenda["kind"],
  start: isoDaysAhead(d as number, h as number),
  end: isoDaysAhead(d as number, ((h as number) + 2) % 24),
  location: location as string,
  visibility: visibility as Agenda["visibility"],
  recurrence: recurrence as string | null,
}));

export interface EventItem {
  id: string;
  slug: string;
  title: string;
  summary: string;
  start: string;
  venue: string;
  address: string;
  lat: number;
  lng: number;
  audience: "public" | "alumni";
  capacity: number;
  registered: number;
  checkedIn: number;
  price: number;
  status: "published" | "draft" | "closed";
  cover: string;
}

export const events: EventItem[] = [
  [
    "Homecoming 2026",
    "A weekend of reunions, campus tours and the annual gala dinner.",
    14,
    "Grand Auditorium",
    "Jl. Ganesha No. 10, Bandung",
    -6.8915,
    107.6107,
    "alumni",
    1200,
    864,
    0,
    350000,
    "published",
  ],
  [
    "Tech Careers Night Jakarta",
    "Panel and networking with alumni leaders in tech.",
    6,
    "GoWork Senayan",
    "Jl. Asia Afrika No. 8, Jakarta",
    -6.2183,
    106.8021,
    "public",
    300,
    241,
    0,
    0,
    "published",
  ],
  [
    "Singapore Chapter Meetup",
    "Casual evening meetup for alumni in Singapore.",
    20,
    "The Working Capitol",
    "1 Keong Saik Rd, Singapore",
    1.2806,
    103.8418,
    "alumni",
    120,
    64,
    0,
    0,
    "published",
  ],
  [
    "Startup Pitch Day",
    "Alumni founders pitch to angel investors from the network.",
    -12,
    "Innovation Hub",
    "Jl. Tamansari No. 64, Bandung",
    -6.8885,
    107.6083,
    "public",
    200,
    200,
    187,
    150000,
    "closed",
  ],
  [
    "Women in Engineering Summit",
    "Keynotes and workshops celebrating alumnae in engineering.",
    34,
    "Hotel Indonesia Kempinski",
    "Jl. M.H. Thamrin No. 1, Jakarta",
    -6.1951,
    106.8231,
    "public",
    500,
    112,
    0,
    250000,
    "draft",
  ],
].map(
  (
    [title, summary, d, venue, address, lat, lng, audience, capacity, registered, checkedIn, price, status],
    i,
  ) => ({
    id: `evt_${i + 1}`,
    slug: (title as string).toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    title: title as string,
    summary: summary as string,
    start: (d as number) >= 0 ? isoDaysAhead(d as number, 18) : isoDaysAgo(-(d as number), 18),
    venue: venue as string,
    address: address as string,
    lat: lat as number,
    lng: lng as number,
    audience: audience as EventItem["audience"],
    capacity: capacity as number,
    registered: registered as number,
    checkedIn: checkedIn as number,
    price: price as number,
    status: status as EventItem["status"],
    cover: placeholder(i + 3, ""),
  }),
);

export interface Ticket {
  id: string;
  code: string;
  eventId: string;
  holder: string;
  holderType: "user" | "member";
  tier: string;
  status: "valid" | "checked_in" | "revoked";
  issuedAt: string;
  signature: string;
}

export const tickets: Ticket[] = Array.from({ length: 18 }, (_, i) => {
  const evt = events[i % 4] as EventItem;
  const isMember = i % 3 === 0;
  return {
    id: `tkt_${i + 1}`,
    code: `AG-${evt.id.slice(4).padStart(2, "0")}-${(48213 + i * 977).toString(36).toUpperCase()}`,
    eventId: evt.id,
    holder: isMember
      ? (members[i % members.length] as ExternalMember).name
      : (users[i % users.length] as InternalUser).name,
    holderType: isMember ? "member" : "user",
    tier: i % 5 === 0 ? "VIP" : "General",
    status: evt.status === "closed" ? (i % 4 === 0 ? "valid" : "checked_in") : i === 7 ? "revoked" : "valid",
    issuedAt: isoDaysAgo(i + 1),
    signature: Array.from({ length: 16 }, () => Math.floor(rand() * 16).toString(16)).join(""),
  };
});

export const memberTickets = tickets.filter((t) => t.holderType === "member").slice(0, 3);

export interface Certificate {
  id: string;
  certNo: string;
  participant: string;
  eventTitle: string;
  issuedAt: string;
  template: string;
}

export const certificates: Certificate[] = [
  {
    id: "crt_1",
    certNo: "NIT/CERT/2026/0412",
    participant: currentMember.name,
    eventTitle: "Startup Pitch Day",
    issuedAt: isoDaysAgo(10),
    template: "Participation A4",
  },
  {
    id: "crt_2",
    certNo: "NIT/CERT/2026/0198",
    participant: currentMember.name,
    eventTitle: "Data Science Bootcamp",
    issuedAt: isoDaysAgo(80),
    template: "Completion A4",
  },
  {
    id: "crt_3",
    certNo: "NIT/CERT/2025/1120",
    participant: currentMember.name,
    eventTitle: "Alumni Leadership Forum",
    issuedAt: isoDaysAgo(300),
    template: "Speaker Landscape",
  },
];

export const supportCategories = [
  { id: "cat_events", name: "Events & Tickets", sla: 8, color: "brand" },
  { id: "cat_billing", name: "Billing & Invoices", sla: 24, color: "amber" },
  { id: "cat_account", name: "Account & Login", sla: 4, color: "emerald" },
  { id: "cat_records", name: "Academic Records", sla: 72, color: "violet" },
  { id: "cat_general", name: "General Inquiry", sla: 48, color: "slate" },
] as const;

export interface SupportMessage {
  id: string;
  author: string;
  authorType: "staff" | "member" | "user";
  body: string;
  at: string;
  attachments: string[];
  internal?: boolean;
}

export interface SupportTicket {
  id: string;
  number: string;
  subject: string;
  categoryId: string;
  priority: "low" | "normal" | "high" | "urgent";
  status: "open" | "pending" | "on_hold" | "resolved" | "closed";
  requester: string;
  requesterType: "member" | "user";
  assignee: string | null;
  eventId: string | null;
  invoiceId: string | null;
  productId: string | null;
  createdAt: string;
  slaDueAt: string;
  messages: SupportMessage[];
}

const subjects = [
  "QR ticket not showing in wallet",
  "Invoice shows wrong company name",
  "Cannot enable passkey on my phone",
  "Request official transcript copy",
  "Refund for Homecoming VIP ticket",
  "Certificate name misspelled",
  "Google login links to wrong account",
  "Question about mentorship program",
  "Merchandise hoodie size exchange",
];

export const supportTickets: SupportTicket[] = subjects.map((subject, i) => {
  const cat = (
    [
      "cat_events",
      "cat_billing",
      "cat_account",
      "cat_records",
      "cat_billing",
      "cat_events",
      "cat_account",
      "cat_general",
      "cat_billing",
    ] as const
  )[i] as string;
  const isMember = i % 2 === 0;
  const requester = isMember ? (members[i] as ExternalMember).name : (users[i + 6] as InternalUser).name;
  return {
    id: `sup_${i + 1}`,
    number: `SUP-${String(1040 + i)}`,
    subject,
    categoryId: cat,
    priority:
      (["high", "normal", "urgent", "low", "high", "normal", "high", "low", "normal"] as const)[i] ??
      "normal",
    status:
      (["open", "pending", "open", "on_hold", "open", "resolved", "pending", "closed", "open"] as const)[i] ??
      "open",
    requester,
    requesterType: isMember ? "member" : "user",
    assignee: i % 3 === 2 ? null : (users[1 + (i % 3)] as InternalUser).name,
    eventId: cat === "cat_events" || i === 4 ? "evt_1" : null,
    invoiceId: cat === "cat_billing" ? `inv_${(i % 4) + 1}` : null,
    productId: i === 8 ? "prd_2" : null,
    createdAt: isoDaysAgo(i, 8 + i),
    slaDueAt: isoDaysAhead(i % 3, 17),
    messages: [
      {
        id: `m${i}a`,
        author: requester,
        authorType: isMember ? "member" : "user",
        body: `Hi team, ${subject.toLowerCase()}. Could you help me check this? Thanks!`,
        at: isoDaysAgo(i, 8 + i),
        attachments: i % 2 ? ["screenshot.png"] : [],
      },
      {
        id: `m${i}b`,
        author: (users[1] as InternalUser).name,
        authorType: "staff",
        body: "Thanks for reaching out — we're looking into it and will update you shortly.",
        at: isoDaysAgo(i, 10 + i),
        attachments: [],
      },
      {
        id: `m${i}c`,
        author: (users[2] as InternalUser).name,
        authorType: "staff",
        body: "Internal: verified the order in commerce, waiting on finance approval.",
        at: isoDaysAgo(i, 11 + i),
        attachments: [],
        internal: true,
      },
    ],
  };
});

export interface Product {
  id: string;
  sku: string;
  name: string;
  kind: "merchandise" | "paid_ticket" | "membership" | "donation";
  price: number;
  stock: number | null;
  status: "active" | "draft" | "archived";
  image: string;
}

export const products: Product[] = [
  {
    id: "prd_1",
    sku: "TKT-HC26-GEN",
    name: "Homecoming 2026 — General",
    kind: "paid_ticket",
    price: 350000,
    stock: 336,
    status: "active",
    image: placeholder(3),
  },
  {
    id: "prd_2",
    sku: "MRC-HOODIE-NV",
    name: "Alumni Hoodie (Navy)",
    kind: "merchandise",
    price: 285000,
    stock: 74,
    status: "active",
    image: placeholder(1),
  },
  {
    id: "prd_3",
    sku: "TKT-HC26-VIP",
    name: "Homecoming 2026 — VIP Gala",
    kind: "paid_ticket",
    price: 1250000,
    stock: 18,
    status: "active",
    image: placeholder(5),
  },
  {
    id: "prd_4",
    sku: "MBR-LIFETIME",
    name: "Lifetime Association Membership",
    kind: "membership",
    price: 2500000,
    stock: null,
    status: "active",
    image: placeholder(6),
  },
  {
    id: "prd_5",
    sku: "MRC-TUMBLER",
    name: "Insulated Tumbler",
    kind: "merchandise",
    price: 145000,
    stock: 0,
    status: "active",
    image: placeholder(2),
  },
  {
    id: "prd_6",
    sku: "TKT-WIE-GEN",
    name: "Women in Engineering Summit",
    kind: "paid_ticket",
    price: 250000,
    stock: 388,
    status: "draft",
    image: placeholder(7),
  },
];

export interface InvoiceLine {
  productId: string;
  description: string;
  qty: number;
  unitPrice: number;
}

export interface Invoice {
  id: string;
  number: string;
  orderId: string;
  customer: string;
  customerType: "member" | "user";
  email: string;
  status: "draft" | "issued" | "paid" | "void" | "overdue";
  issuedAt: string;
  dueAt: string;
  lines: InvoiceLine[];
  discount: number;
  taxRate: number;
  payments: { id: string; method: string; amount: number; at: string; reference: string }[];
}

export const invoices: Invoice[] = [
  {
    id: "inv_1",
    number: "INV/2026/11/00041",
    orderId: "ord_1",
    customer: currentMember.name,
    customerType: "member",
    email: currentMember.email,
    status: "paid",
    issuedAt: isoDaysAgo(9),
    dueAt: isoDaysAgo(2),
    lines: [
      { productId: "prd_1", description: "Homecoming 2026 — General", qty: 2, unitPrice: 350000 },
      { productId: "prd_2", description: "Alumni Hoodie (Navy) · L", qty: 1, unitPrice: 285000 },
    ],
    discount: 50000,
    taxRate: 0.11,
    payments: [{ id: "pay_1", method: "QRIS", amount: 1037850, at: isoDaysAgo(8), reference: "QR-88213091" }],
  },
  {
    id: "inv_2",
    number: "INV/2026/11/00042",
    orderId: "ord_2",
    customer: (users[7] as InternalUser).name,
    customerType: "user",
    email: (users[7] as InternalUser).email,
    status: "issued",
    issuedAt: isoDaysAgo(4),
    dueAt: isoDaysAhead(10),
    lines: [{ productId: "prd_3", description: "Homecoming 2026 — VIP Gala", qty: 1, unitPrice: 1250000 }],
    discount: 0,
    taxRate: 0.11,
    payments: [],
  },
  {
    id: "inv_3",
    number: "INV/2026/11/00043",
    orderId: "ord_3",
    customer: (members[2] as ExternalMember).name,
    customerType: "member",
    email: (members[2] as ExternalMember).email,
    status: "overdue",
    issuedAt: isoDaysAgo(20),
    dueAt: isoDaysAgo(6),
    lines: [
      { productId: "prd_4", description: "Lifetime Association Membership", qty: 1, unitPrice: 2500000 },
    ],
    discount: 250000,
    taxRate: 0.11,
    payments: [],
  },
  {
    id: "inv_4",
    number: "INV/2026/12/00001",
    orderId: "ord_4",
    customer: currentMember.name,
    customerType: "member",
    email: currentMember.email,
    status: "issued",
    issuedAt: isoDaysAgo(0),
    dueAt: isoDaysAhead(14),
    lines: [{ productId: "prd_5", description: "Insulated Tumbler", qty: 3, unitPrice: 145000 }],
    discount: 0,
    taxRate: 0.11,
    payments: [],
  },
];

/** Computes invoice totals (subtotal − discount, then tax) in whole rupiah. */
export function invoiceTotals(inv: Invoice) {
  const subtotal = inv.lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
  const taxable = Math.max(0, subtotal - inv.discount);
  const tax = Math.round(taxable * inv.taxRate);
  const total = taxable + tax;
  const paid = inv.payments.reduce((s, p) => s + p.amount, 0);
  return { subtotal, taxable, tax, total, paid, balance: total - paid };
}

export const orders = invoices.map((inv, i) => ({
  id: inv.orderId,
  number: `ORD-${26110 + i}`,
  customer: inv.customer,
  customerType: inv.customerType,
  items: inv.lines.reduce((s, l) => s + l.qty, 0),
  total: invoiceTotals(inv).total,
  status:
    inv.status === "paid" ? "fulfilled" : inv.status === "overdue" ? "awaiting_payment" : "awaiting_payment",
  invoiceId: inv.id,
  createdAt: inv.issuedAt,
}));

export type Severity = "debug" | "info" | "warn" | "error" | "fatal";
export interface LogEntry {
  id: string;
  at: string;
  severity: Severity;
  correlationId: string;
  message: string;
  source: string;
  ip: string;
  geo: string;
  actor: string | null;
  detail: Record<string, string | number | boolean | null>;
  stack?: string;
}

const ips = ["103.28.12.4", "182.253.91.20", "36.72.218.11", "114.124.5.92", "8.29.230.18", "2001:db8::42"];
const geos = ["Jakarta, ID", "Bandung, ID", "Surabaya, ID", "Singapore, SG", "Tokyo, JP", "Frankfurt, DE"];
const cid = () => Array.from({ length: 12 }, () => Math.floor(rand() * 16).toString(16)).join("");

function makeLogs(
  kind: string,
  count: number,
  gen: (i: number) => Partial<LogEntry> & { message: string },
): LogEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `${kind}_${i + 1}`,
    at: new Date(Date.UTC(2026, 11, 1, 5, 40) - i * 1000 * 60 * (7 + Math.floor(rand() * 50))).toISOString(),
    severity: "info" as Severity,
    correlationId: `req_${cid()}`,
    source: kind,
    ip: pick(ips),
    geo: pick(geos),
    actor: null,
    detail: {},
    ...gen(i),
  }));
}

export const logs: Record<"system" | "access" | "audit" | "mcp", LogEntry[]> = {
  system: makeLogs("system", 28, (i) => {
    const sev = pick<Severity>(["info", "info", "warn", "error", "debug", "fatal", "warn"]);
    const msgs: Record<Severity, string> = {
      debug: "Theme template cache warmed (14 templates)",
      info: "GeoIP database hot-swapped (GeoLite2-City 2026-11-28)",
      warn: "SMTP delivery retry scheduled (attempt 2/5)",
      error: "sharp: input image exceeds limitInputPixels (40,000,000)",
      fatal: "Database pool exhausted: 20/20 connections busy for 30s",
    };
    return {
      severity: sev,
      message: msgs[sev],
      source: pick(["http", "queue", "media", "mailer", "geoip", "db"]),
      detail: { worker: `w-${i % 4}`, pid: 4100 + i, build: "0.1.0-a3f9c1" },
      ...(sev === "error" || sev === "fatal"
        ? {
            stack: `Error: ${msgs[sev]}\n    at processArticleImage (src/server/media/optimizer.ts:88:13)\n    at ImageQueue.run (src/server/media/queue.ts:41:22)\n    at async Worker.drain (src/server/jobs/worker.ts:19:5)`,
          }
        : {}),
    };
  }),
  access: makeLogs("access", 40, () => {
    const status = pick([200, 200, 200, 304, 201, 302, 403, 404, 429, 500]);
    const route = pick([
      "GET /",
      "POST /api/rpc · article.save",
      "GET /attachments/pub/2026/11/12/images/…webp",
      "POST /api/upload/chunk",
      "GET /portal/tickets",
      "POST /api/rpc · event.checkin",
      "GET /search?q=mentor",
      "POST /api/auth/login",
    ]);
    return {
      severity: status >= 500 ? "error" : status >= 400 ? "warn" : "info",
      message: `${route} → ${status}`,
      source: "http",
      detail: {
        status,
        duration_ms: Math.floor(4 + rand() * 380),
        bytes: Math.floor(rand() * 90000),
        ua: pick(["Chrome 142", "Safari 19", "Firefox 145", "curl/8.9"]),
      },
    };
  }),
  audit: makeLogs("audit", 24, (i) => {
    const actions = [
      "settings.update · theme_policy",
      "user.role.assign · editor",
      "module.toggle · forum=off",
      "article.publish",
      "member.status · suspended",
      "oauth.client.create",
      "mcp.rule.update",
      "settings.update · panel_slug",
      "auth.mfa.enroll · totp",
      "invoice.void",
    ];
    return {
      severity: i % 7 === 0 ? "warn" : "info",
      message: actions[i % actions.length] as string,
      source: "audit",
      actor: (users[i % 4] as InternalUser).name,
      detail: { resource: actions[i % actions.length]?.split(" ")[0] ?? "", before: "…", after: "…" },
    };
  }),
  mcp: makeLogs("mcp", 22, (i) => {
    const tools = [
      "search_alumni",
      "list_upcoming_events",
      "draft_announcement",
      "sql.events_by_city",
      "get_invoice_status",
      "webhook.notify_slack",
    ];
    const denied = i % 6 === 4;
    return {
      severity: denied ? "warn" : "info",
      message: `${denied ? "DENIED" : "OK"} tools/call ${tools[i % tools.length]}`,
      source: "mcp",
      actor: pick([
        "Claude Desktop (oauth: cl_9f2a)",
        "Gemini Nano (in-browser)",
        "Ops Bot (client_credentials)",
      ]),
      detail: {
        duration_ms: Math.floor(20 + rand() * 900),
        rule: denied ? "pii-requires-approval" : "default-allow",
        masked_fields: denied ? 0 : Math.floor(rand() * 3),
      },
    };
  }),
};

export const analyticsDaily = Array.from({ length: 30 }, (_, i) => ({
  date: new Date(Date.UTC(2026, 10, 2 + i)).toISOString().slice(0, 10),
  pageviews: Math.floor(3200 + Math.sin(i / 3) * 900 + rand() * 800 + i * 40),
  visitors: Math.floor(1100 + Math.sin(i / 4) * 300 + rand() * 300 + i * 15),
  signups: Math.floor(8 + rand() * 25),
  revenue: Math.floor((2 + rand() * 9) * 1_000_000),
}));

export const cohortGrowth = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map(
  (year, i) => ({
    year,
    alumni: 2400 + i * 310 + Math.floor(rand() * 200),
  }),
);

export const geoDistribution = [
  { country: "Indonesia", code: "ID", count: 38120 },
  { country: "Singapore", code: "SG", count: 3410 },
  { country: "United States", code: "US", count: 2210 },
  { country: "Japan", code: "JP", count: 1380 },
  { country: "Germany", code: "DE", count: 980 },
  { country: "Australia", code: "AU", count: 910 },
  { country: "Other (56)", code: "--", count: 1290 },
];

export const activityFeed = [
  {
    who: "Sari Wulandari",
    what: "published",
    target: "Class of 2016 Reunion Recap",
    at: isoDaysAgo(0, 4),
    kind: "article",
  },
  {
    who: "Ops Bot",
    what: "checked in 42 tickets for",
    target: "Startup Pitch Day",
    at: isoDaysAgo(0, 3),
    kind: "event",
  },
  {
    who: "Budi Santoso",
    what: "replied to",
    target: "SUP-1040 · QR ticket not showing",
    at: isoDaysAgo(0, 2),
    kind: "support",
  },
  { who: "Aditya Pratama", what: "disabled module", target: "Forum", at: isoDaysAgo(1, 7), kind: "module" },
  {
    who: "System",
    what: "hot-swapped GeoIP database",
    target: "GeoLite2-City",
    at: isoDaysAgo(1, 2),
    kind: "system",
  },
  {
    who: "Rizky Hidayat",
    what: "issued invoice",
    target: "INV/2026/11/00042",
    at: isoDaysAgo(2, 6),
    kind: "commerce",
  },
];

export const forumCategories = [
  { id: "fc_1", name: "General Discussion", threads: 412, posts: 5210 },
  { id: "fc_2", name: "Careers & Hiring", threads: 238, posts: 2034 },
  { id: "fc_3", name: "Chapters & Meetups", threads: 96, posts: 801 },
  { id: "fc_4", name: "Ask the Mentors", threads: 151, posts: 1302 },
];

export const forumThreads = [
  {
    id: "ft_1",
    category: "fc_2",
    title: "Hiring: Senior Backend Engineer (Go) — Jakarta / Remote",
    author: "Kevin Tan",
    replies: 18,
    views: 920,
    lastActivity: isoDaysAgo(0, 3),
    pinned: true,
  },
  {
    id: "ft_2",
    category: "fc_1",
    title: "Who's going to Homecoming 2026? Carpool thread 🚗",
    author: "Laras Siregar",
    replies: 64,
    views: 2110,
    lastActivity: isoDaysAgo(0, 1),
    pinned: false,
  },
  {
    id: "ft_3",
    category: "fc_4",
    title: "Moving from civil engineering to product management?",
    author: "Fajar Nugroho",
    replies: 23,
    views: 780,
    lastActivity: isoDaysAgo(1, 5),
    pinned: false,
  },
  {
    id: "ft_4",
    category: "fc_3",
    title: "Berlin chapter: December Glühwein meetup",
    author: "Clara Halim",
    replies: 9,
    views: 210,
    lastActivity: isoDaysAgo(2, 9),
    pinned: false,
  },
  {
    id: "ft_5",
    category: "fc_1",
    title: "Share your favorite campus memory from the 2000s",
    author: "Hendra Wijaya",
    replies: 131,
    views: 5400,
    lastActivity: isoDaysAgo(3, 4),
    pinned: false,
  },
];

export const jobs = [
  {
    id: "job_1",
    title: "Senior Backend Engineer",
    company: "Gojek",
    location: "Jakarta · Hybrid",
    type: "Full-time",
    referrer: "Kevin Tan",
    postedAt: isoDaysAgo(2),
    status: "open",
  },
  {
    id: "job_2",
    title: "Structural Engineer",
    company: "Wika",
    location: "Surabaya",
    type: "Full-time",
    referrer: "Budi Santoso",
    postedAt: isoDaysAgo(5),
    status: "open",
  },
  {
    id: "job_3",
    title: "Product Designer",
    company: "Tokopedia",
    location: "Remote (ID)",
    type: "Contract",
    referrer: "Putri Lestari",
    postedAt: isoDaysAgo(9),
    status: "open",
  },
  {
    id: "job_4",
    title: "Data Analyst Intern",
    company: "Bank Mandiri",
    location: "Jakarta",
    type: "Internship",
    referrer: "Dewi Kusuma",
    postedAt: isoDaysAgo(14),
    status: "closed",
  },
];

export const mentors = [
  {
    id: "mnt_1",
    name: "Ayu Permata",
    expertise: ["Product", "Leadership"],
    cohort: 2009,
    mentees: 4,
    capacity: 5,
    match: 92,
  },
  {
    id: "mnt_2",
    name: "Michael Halim",
    expertise: ["Venture", "Fundraising"],
    cohort: 2005,
    mentees: 2,
    capacity: 3,
    match: 87,
  },
  {
    id: "mnt_3",
    name: "Intan Siregar",
    expertise: ["Data Science", "ML"],
    cohort: 2013,
    mentees: 5,
    capacity: 5,
    match: 81,
  },
  {
    id: "mnt_4",
    name: "Yusuf Wijaya",
    expertise: ["Civil", "Project Mgmt"],
    cohort: 2007,
    mentees: 1,
    capacity: 4,
    match: 76,
  },
];

export const businesses = [
  { id: "biz_1", name: "Kopi Ganesha", owner: "Fajar Nugroho", category: "F&B", city: "Bandung" },
  {
    id: "biz_2",
    name: "Arsitek Nusantara Studio",
    owner: "Laras Siregar",
    category: "Architecture",
    city: "Jakarta",
  },
  {
    id: "biz_3",
    name: "Greenvolt Energy",
    owner: "Clara Halim",
    category: "Climate Tech",
    city: "Singapore",
  },
];

export const campaigns = [
  {
    id: "cmp_1",
    title: "Rector's Scholarship Endowment 2026",
    goal: 15_000_000_000,
    raised: 12_140_000_000,
    donors: 3120,
    endsAt: isoDaysAhead(31),
    status: "active",
  },
  {
    id: "cmp_2",
    title: "New Library Wing",
    goal: 8_000_000_000,
    raised: 2_930_000_000,
    donors: 860,
    endsAt: isoDaysAhead(120),
    status: "active",
  },
  {
    id: "cmp_3",
    title: "Student Emergency Fund",
    goal: 500_000_000,
    raised: 512_400_000,
    donors: 1402,
    endsAt: isoDaysAgo(3),
    status: "completed",
  },
];

export const donations = [
  {
    id: "don_1",
    donor: "Anonymous",
    campaign: "cmp_1",
    amount: 25_000_000,
    at: isoDaysAgo(0, 3),
    receipt: "RCPT-2026-8812",
  },
  {
    id: "don_2",
    donor: "Ayu Permata",
    campaign: "cmp_1",
    amount: 5_000_000,
    at: isoDaysAgo(0, 2),
    receipt: "RCPT-2026-8811",
  },
  {
    id: "don_3",
    donor: "Class of 2016",
    campaign: "cmp_2",
    amount: 120_000_000,
    at: isoDaysAgo(1, 4),
    receipt: "RCPT-2026-8807",
  },
];

export const resourceActions: Record<string, string[]> = {
  article: ["read", "create", "update", "publish", "delete"],
  media: ["read", "upload", "delete"],
  user: ["read", "create", "update", "delete"],
  member: ["read", "update", "suspend"],
  event: ["read", "create", "update", "checkin"],
  agenda: ["read", "create", "update"],
  support: ["read", "reply", "assign"],
  invoice: ["read", "create", "void"],
  settings: ["read", "update"],
  module: ["toggle"],
  log: ["read", "export"],
  mcp: ["manage", "execute"],
};

/** Default `resource:action` grants per role. */
export const roleGrants: Record<string, string[]> = {
  superadmin: Object.entries(resourceActions).flatMap(([r, as]) => as.map((a) => `${r}:${a}`)),
  admin: Object.entries(resourceActions)
    .filter(([r]) => r !== "settings")
    .flatMap(([r, as]) => as.map((a) => `${r}:${a}`))
    .concat(["settings:read"]),
  editor: [
    "article:read",
    "article:create",
    "article:update",
    "article:publish",
    "media:read",
    "media:upload",
    "event:read",
    "agenda:read",
    "agenda:create",
    "agenda:update",
  ],
  author: ["article:read", "article:create", "article:update", "media:read", "media:upload"],
  contributor: ["article:read", "article:create", "media:read"],
  user: ["article:read", "event:read", "agenda:read"],
  "chapter-lead": [
    "event:read",
    "event:create",
    "event:update",
    "event:checkin",
    "member:read",
    "support:read",
  ],
};

export const oauthClients = [
  {
    id: "cl_9f2a",
    name: "Claude Desktop (MCP)",
    type: "public",
    grants: ["authorization_code", "pkce"],
    scopes: ["mcp:tools", "alumni:read"],
    trusted: false,
    createdAt: isoDaysAgo(30),
  },
  {
    id: "cl_ops1",
    name: "Ops Bot",
    type: "confidential",
    grants: ["client_credentials"],
    scopes: ["mcp:tools", "events:checkin"],
    trusted: true,
    createdAt: isoDaysAgo(90),
  },
  {
    id: "cl_lms7",
    name: "Campus LMS",
    type: "confidential",
    grants: ["authorization_code"],
    scopes: ["profile", "alumni:read"],
    trusted: true,
    createdAt: isoDaysAgo(180),
  },
];

export const scopeDescriptions: Record<string, string> = {
  profile: "See your name, photo and graduation cohort",
  "alumni:read": "Search the verified alumni directory",
  "mcp:tools": "Run approved AlumniGrad tools on your behalf",
  "events:checkin": "Check in event tickets",
};

export interface McpDeclaration {
  id: string;
  kind: "tool" | "resource" | "prompt";
  name: string;
  description: string;
  binding: "rpc" | "sql" | "webhook";
  target: string;
  enabled: boolean;
}

export const mcpDeclarations: McpDeclaration[] = [
  {
    id: "mcd_1",
    kind: "tool",
    name: "search_alumni",
    description: "Search verified alumni by name, cohort, major or company.",
    binding: "rpc",
    target: "search.global",
    enabled: true,
  },
  {
    id: "mcd_2",
    kind: "tool",
    name: "list_upcoming_events",
    description: "List published events in the next N days.",
    binding: "rpc",
    target: "event.list",
    enabled: true,
  },
  {
    id: "mcd_3",
    kind: "tool",
    name: "events_by_city",
    description: "Count registrations grouped by venue city.",
    binding: "sql",
    target: "SELECT city, COUNT(*) FROM event_registrations … WHERE event_id = :event_id",
    enabled: true,
  },
  {
    id: "mcd_4",
    kind: "tool",
    name: "notify_slack",
    description: "Post a message to the #alumni-ops webhook.",
    binding: "webhook",
    target: "https://hooks.example.com/alumni-ops",
    enabled: false,
  },
  {
    id: "mcd_5",
    kind: "resource",
    name: "alumnigrad://agenda/upcoming",
    description: "Upcoming institutional agenda as JSON.",
    binding: "rpc",
    target: "agenda.upcoming",
    enabled: true,
  },
  {
    id: "mcd_6",
    kind: "prompt",
    name: "draft_announcement",
    description: "Draft a targeted announcement for a cohort or major.",
    binding: "rpc",
    target: "article.save",
    enabled: true,
  },
];

export const mcpRules = [
  {
    id: "mcr_1",
    name: "pii-requires-approval",
    match: "tools/* returning user.email|phone",
    effect: "require_approval",
    detail: "Human-in-the-loop approval by admin",
    enabled: true,
  },
  {
    id: "mcr_2",
    name: "mask-contact-fields",
    match: "search_alumni",
    effect: "mask",
    detail: "Mask email, phone → a***@***",
    enabled: true,
  },
  {
    id: "mcr_3",
    name: "rate-limit-external",
    match: "client_type = public",
    effect: "rate_limit",
    detail: "30 calls / minute / client",
    enabled: true,
  },
  {
    id: "mcr_4",
    name: "grant-event-checkin",
    match: "events:checkin scope",
    effect: "require_grant",
    detail: "Requires event:checkin grant",
    enabled: true,
  },
];

export const geoipProviders = [
  {
    id: "gip_1",
    name: "MaxMind GeoLite2-City",
    mode: "api",
    url: "https://download.maxmind.com/geoip/databases/GeoLite2-City/download?suffix=tar.gz",
    auth: "Basic (account_id:license_key)",
    schedule: "Weekly · Tue 03:00",
    lastUpdated: isoDaysAgo(1, 2),
    size: "68.2 MB",
    active: true,
  },
  {
    id: "gip_2",
    name: "DB-IP Lite ASN",
    mode: "direct_url",
    url: "https://download.db-ip.com/free/dbip-asn-lite-2026-12.mmdb.gz",
    auth: "None",
    schedule: "Monthly",
    lastUpdated: isoDaysAgo(29),
    size: "9.1 MB",
    active: true,
  },
];

export const geocodingProviders = [
  {
    id: "geo_1",
    preset: "nominatim_public",
    name: "Nominatim (Public)",
    key: false,
    note: "1 req/s throttle · User-Agent enforced",
    active: true,
  },
  {
    id: "geo_2",
    preset: "nominatim_self",
    name: "Nominatim (Self-hosted)",
    key: true,
    note: "https://geo.nit.ac.id",
    active: false,
  },
  {
    id: "geo_3",
    preset: "google",
    name: "Google Maps Geocoding",
    key: true,
    note: "API key encrypted at rest",
    active: false,
  },
  {
    id: "geo_4",
    preset: "mapbox",
    name: "Mapbox",
    key: true,
    note: "Access token encrypted at rest",
    active: false,
  },
  {
    id: "geo_5",
    preset: "custom",
    name: "OpenCage (Custom)",
    key: true,
    note: "results.0.geometry.lat / results.0.geometry.lng",
    active: false,
  },
];

export const emailProviders = [
  { id: "eml_1", kind: "smtp", name: "Campus SMTP", detail: "smtp.nit.ac.id:587 · STARTTLS", active: false },
  { id: "eml_2", kind: "resend", name: "Resend", detail: "Domain alumni.nit.ac.id verified", active: true },
  { id: "eml_3", kind: "sendgrid", name: "SendGrid", detail: "Not configured", active: false },
  { id: "eml_4", kind: "brevo", name: "Brevo", detail: "Not configured", active: false },
  { id: "eml_5", kind: "ses", name: "Amazon SES", detail: "ap-southeast-3 · sandbox", active: false },
];

export const themesList = [
  {
    slug: "default",
    name: "Nusantara Default",
    version: "1.0.0",
    author: "AlumniGrad",
    active: true,
    preview: placeholder(0, "Default"),
  },
  {
    slug: "campus-classic",
    name: "Campus Classic",
    version: "0.9.2",
    author: "NIT Comms",
    active: false,
    preview: placeholder(4, "Classic"),
  },
  {
    slug: "minimal-ink",
    name: "Minimal Ink",
    version: "1.2.0",
    author: "Community",
    active: false,
    preview: placeholder(6, "Minimal"),
  },
];

export const newsletterCampaigns = [
  {
    id: "nl_1",
    subject: "December Alumni Digest",
    segment: "All alumni",
    status: "draft",
    recipients: 41230,
    openRate: null,
    clickRate: null,
    sentAt: null,
  },
  {
    id: "nl_2",
    subject: "Homecoming 2026: Early-bird ends Friday",
    segment: "Cohorts 2010–2020",
    status: "sent",
    recipients: 18200,
    openRate: 0.48,
    clickRate: 0.12,
    sentAt: isoDaysAgo(6),
  },
  {
    id: "nl_3",
    subject: "Scholarship Endowment Update",
    segment: "Donors",
    status: "scheduled",
    recipients: 3120,
    openRate: null,
    clickRate: null,
    sentAt: isoDaysAhead(2),
  },
];

export const formatIDR = (n: number) => `Rp ${n.toLocaleString("id-ID")}`;
export const formatDate = (
  iso: string,
  opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" },
) => new Date(iso).toLocaleDateString("en-GB", opts);
export const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
export const formatBytes = (n: number) =>
  n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
