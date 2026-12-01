import { beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { createMember } from "../../src/server/accounts";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import { issueCertificate, persistCertificatePdf } from "../../src/server/content/certificates";
import {
  loadModuleTranslator,
  MODULE_TRANSLATION_KEYS,
  MODULE_TRANSLATIONS_ID,
} from "../../src/server/content/i18n";
import { newId, toDbTime } from "../../src/server/db";
import { RPC_ERRORS } from "../../src/server/rpc/core";
import { certificateMethods } from "../../src/server/rpc/methods/certificates";
import { commerceMethods } from "../../src/server/rpc/methods/commerce";
import { supportMethods } from "../../src/server/rpc/methods/support";
import { registry } from "../../src/server/rpc/registry";
import { MemoryRateLimiter } from "../../src/server/security/rate-limit";
import { SettingsStore } from "../../src/server/settings-store";
import { defaultUploadsRoot } from "../../src/server/upload/http";
import { freshDb, PASSWORD } from "./helpers";

const SITE = "https://alumni.alumnigrad.example";

type Loose = Record<string, unknown>;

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
  const rpc = async (method: string, params: object = {}, auth?: { cookie: string; csrf: string }) => {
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
  const login = async (scope: "users" | "members", loginName: string) => {
    const { res, body } = await rpc("auth.login", { scope, login: loginName, password: PASSWORD });
    return {
      cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "",
      csrf: body.result?.csrfToken as string,
    };
  };
  const userId = (username: string, roles: string[]) =>
    import("../../src/server/accounts").then(({ createUser }) =>
      createUser(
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
      ),
    );
  return { db, settings, config, fetch, rpc, login, userId, site };
}

let app: Awaited<ReturnType<typeof bootE2>>;
let admin: { cookie: string; csrf: string };
let author: { cookie: string; csrf: string };
let memberId = "";
let eventId = "";
let templateId = "";
let ticketId = "";
let ticket2Id = "";

const LAYOUT = JSON.stringify({
  width: 841.89,
  height: 595.28,
  fields: [
    { key: "{{participant_name}}", x: 500, y: 400, size: 28, align: "center" },
    { key: "{{event_title}}", x: 500, y: 500, size: 18 },
    { key: "{{cert_no}}", x: 500, y: 600, size: 12 },
    { key: "{{qr_code}}", x: 850, y: 850, size: 24 },
  ],
});

async function seedTicket(memberOwnerId: string, code: string): Promise<string> {
  const id = newId();
  await app.db.sql`INSERT INTO tickets (id, code, event_id, member_id, hmac_signature, status)
    VALUES (${id}, ${code}, ${eventId}, ${memberOwnerId}, ${"a".repeat(64)}, 'valid')`;
  return id;
}

beforeAll(async () => {
  app = await bootE2();
  await app.userId("root", ["superadmin"]);
  await app.userId("writer", ["author"]);
  memberId = await createMember(
    app.db,
    {
      email: "partner@acme.test",
      displayName: "Partner",
      organization: "Acme",
      password: PASSWORD,
      status: "active",
    },
    app.site,
  );
  admin = await app.login("users", "root");
  author = await app.login("users", "writer");
  eventId = newId();
  await app.db.sql`INSERT INTO events (id, slug, title, starts_at, capacity, status)
    VALUES (${eventId}, 'startup-pitch-day', 'Startup Pitch Day', ${toDbTime(new Date("2026-11-20T09:00:00Z"))}, 100, 'published')`;
  templateId = newId();
  await app.db
    .sql`INSERT INTO certificate_templates (id, name, layout) VALUES (${templateId}, 'Participation A4', ${LAYOUT})`;
  ticketId = await seedTicket(memberId, "TKT-0001");
  ticket2Id = await seedTicket(memberId, "TKT-0002");
});

describe("certificates", () => {
  test("issue renders a real PDF and verify accepts it", async () => {
    const { body } = await app.rpc("certificate.issue", { ticketId, templateId }, admin);
    expect(body.error).toBeUndefined();
    const cert = body.result as Loose;
    expect(cert.certNumber as string).toMatch(/^OG\/CERT\/\d{4}\/\d{4}$/);
    expect(cert.participantName).toBe("Partner");
    expect(cert.signature as string).toHaveLength(64);
    const pdf = Buffer.from(cert.pdfBase64 as string, "base64");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(cert.pdfBytes).toBe(pdf.length);
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBe(1);

    const verified = await app.rpc("certificate.verify", { certNo: cert.certNumber as string });
    expect(verified.body.result).toMatchObject({ valid: true, verifiedByHmac: false });
    const verifiedHmac = await app.rpc("certificate.verify", {
      certNo: cert.certNumber as string,
      signature: cert.signature as string,
    });
    expect(verifiedHmac.body.result).toMatchObject({ valid: true, verifiedByHmac: true });
  });

  test("verify rejects a forged signature and unknown numbers", async () => {
    const { body } = await app.rpc("certificate.issue", { ticketId: ticket2Id, templateId }, admin);
    const cert = body.result as Loose;
    const forged = await app.rpc("certificate.verify", {
      certNo: cert.certNumber as string,
      signature: "0".repeat(64),
    });
    expect(forged.body.result).toMatchObject({ valid: false, verifiedByHmac: false });
    const unknown = await app.rpc("certificate.verify", { certNo: "OG/CERT/2026/9999" });
    expect(unknown.body.result).toMatchObject({ valid: false });
  });

  test("issue refuses a duplicate certificate for the same ticket", async () => {
    const { body } = await app.rpc("certificate.issue", { ticketId, templateId }, admin);
    expect(body.error?.code).toBe(RPC_ERRORS.conflict);
  });

  test("issue validates template coordinates", async () => {
    const badId = newId();
    await app.db
      .sql`INSERT INTO certificate_templates (id, name, layout) VALUES (${badId}, 'Bad', ${JSON.stringify({
      width: 800,
      height: 600,
      fields: [{ key: "{{participant_name}}", x: 1500, y: 100, size: 24 }],
    })})`;
    const freshTicket = await seedTicket(memberId, "TKT-0003");
    const { body } = await app.rpc("certificate.issue", { ticketId: freshTicket, templateId: badId }, admin);
    expect(body.error?.code).toBe(RPC_ERRORS.invalidParams);
    expect(body.error?.message).toContain("0–1000");
  });

  test("list is cursor-paginated and staff-only", async () => {
    const page1 = await app.rpc("certificate.list", { limit: 1 }, admin);
    expect(page1.body.error).toBeUndefined();
    const items1 = (page1.body.result as Loose).items as Loose[];
    expect(items1).toHaveLength(1);
    const cursor = (page1.body.result as Loose).nextCursor as string;
    expect(cursor).toBeTruthy();
    const page2 = await app.rpc("certificate.list", { limit: 1, cursor }, admin);
    const items2 = (page2.body.result as Loose).items as Loose[];
    expect(items2).toHaveLength(1);
    expect(items2[0]?.id).not.toBe(items1[0]?.id);
    expect((page2.body.result as Loose).nextCursor).toBeNull();

    const denied = await app.rpc("certificate.list", {}, author);
    expect(denied.body.error?.code).toBe(RPC_ERRORS.forbidden);
    const anon = await app.rpc("certificate.list", {});
    expect(anon.body.error?.code).toBe(RPC_ERRORS.unauthenticated);
  });

  test("get by id and by certNo; unknown is not found", async () => {
    const listed = await app.rpc("certificate.list", { limit: 1 }, admin);
    const first = ((listed.body.result as Loose).items as Loose[])[0] as Loose;
    const byId = await app.rpc("certificate.get", { id: first.id as string }, admin);
    expect(byId.body.result).toMatchObject({ certNumber: first.certNumber });
    const byNo = await app.rpc("certificate.get", { certNo: first.certNumber as string }, admin);
    expect(byNo.body.result).toMatchObject({ id: first.id });
    const missing = await app.rpc("certificate.get", { id: newId() }, admin);
    expect(missing.body.error?.code).toBe(RPC_ERRORS.notFound);
  });

  test("en DB override wins over the bundle for certificate errors", async () => {
    // The staff caller renders in `en` (preferred_locale), so the `en` row applies.
    await app.db.sql`UPDATE users SET preferred_locale = 'en' WHERE username = 'root'`;
    await app.db
      .sql`INSERT INTO translations (id, locale, domain, context, source_key, default_value, value, is_override, updated_at)
      VALUES (${newId()}, 'en', 'core', '', 'Certificate template not found', 'Certificate template not found', 'CUSTOM EN OVERRIDE', 1, ${toDbTime(new Date())})`;
    const freshTicket = await seedTicket(memberId, "TKT-0004");
    const { body } = await app.rpc(
      "certificate.issue",
      { ticketId: freshTicket, templateId: newId() },
      admin,
    );
    expect(body.error?.code).toBe(RPC_ERRORS.notFound);
    expect(body.error?.message).toBe("CUSTOM EN OVERRIDE");
  });
});

describe("certificate PDF persistence", () => {
  /** Absolute path of a persisted PDF under the test app's uploads root. */
  const diskPath = (pdfUrl: string): string =>
    join(process.cwd(), defaultUploadsRoot(app.config.databaseUrl), pdfUrl.slice("/attachments/".length));

  test("issue persists the PDF to media and links it from the certificate", async () => {
    const freshTicket = await seedTicket(memberId, "TKT-PERSIST-1");
    const { body } = await app.rpc("certificate.issue", { ticketId: freshTicket, templateId }, admin);
    expect(body.error).toBeUndefined();
    const cert = body.result as Loose;
    expect(cert.fileMediaId as string).toMatch(/^[0-9a-f-]{36}$/);
    expect(cert.pdfUrl as string).toMatch(
      /^\/attachments\/priv\/\d{4}\/\d{2}\/\d{2}\/documents\/[0-9a-f-]{36}\.pdf$/,
    );
    const rows = await app.db.sql`SELECT * FROM media WHERE id = ${cert.fileMediaId as string}`;
    const media = rows[0] as Loose;
    expect(media).toBeDefined();
    expect(media.mime_type).toBe("application/pdf");
    expect(media.media_type).toBe("documents");
    expect(media.upload_context).toBe("certificate");
    expect(Number(media.is_public)).toBe(0);
    expect(Number(media.byte_size)).toBe(cert.pdfBytes as number);
    const pdf = Buffer.from(cert.pdfBase64 as string, "base64");
    expect(media.sha256).toBe(createHash("sha256").update(pdf).digest("hex"));
    expect(String(media.original_name)).toBe(`${String(cert.certNumber).replaceAll("/", "-")}.pdf`);
    expect(String(media.uploaded_by)).toBeTruthy();
    // The bytes on disk are exactly the bytes returned to the caller.
    expect(Buffer.from(await readFile(diskPath(cert.pdfUrl as string)))).toEqual(pdf);
    // certificate.get exposes the same link.
    const fetched = await app.rpc("certificate.get", { id: cert.id as string }, admin);
    expect(fetched.body.result).toMatchObject({
      fileMediaId: cert.fileMediaId,
      pdfUrl: cert.pdfUrl,
    });
    await rm(diskPath(cert.pdfUrl as string), { force: true });
  });

  test("a private certificate PDF needs a signed key, then serves the stored bytes", async () => {
    const freshTicket = await seedTicket(memberId, "TKT-PERSIST-2");
    const { body } = await app.rpc("certificate.issue", { ticketId: freshTicket, templateId }, admin);
    const cert = body.result as Loose;
    const pdf = Buffer.from(cert.pdfBase64 as string, "base64");
    const anon = await app.fetch(new Request(`${SITE}${cert.pdfUrl as string}`));
    expect(anon.status).toBe(403);
    const signed = await app.rpc("media.sign", { id: cert.fileMediaId as string }, admin);
    expect(signed.body.error).toBeUndefined();
    const served = await app.fetch(new Request(`${SITE}${(signed.body.result as Loose).url as string}`));
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await served.arrayBuffer())).toEqual(pdf);
    await rm(diskPath(cert.pdfUrl as string), { force: true });
  });

  test("re-persisting the same certificate returns the same media row, no duplicate", async () => {
    const freshTicket = await seedTicket(memberId, "TKT-PERSIST-3");
    const { body } = await app.rpc("certificate.issue", { ticketId: freshTicket, templateId }, admin);
    const cert = body.result as Loose;
    const before = await app.db.sql`SELECT COUNT(*) AS n FROM media WHERE upload_context = 'certificate'`;
    const scratch = await mkdtemp(join(tmpdir(), "alumnigrad-cert-"));
    try {
      const again = await persistCertificatePdf(app.db, scratch, {
        certificateId: cert.id as string,
        certNumber: cert.certNumber as string,
        pdf: Buffer.from("%PDF-1.4 fake second render", "utf8"),
        uploaderId: null,
      });
      expect(again.mediaId).toBe(cert.fileMediaId as string);
      expect(again.storagePath).toBe((cert.pdfUrl as string).slice("/attachments/".length));
      const after = await app.db.sql`SELECT COUNT(*) AS n FROM media WHERE upload_context = 'certificate'`;
      expect(Number((after[0] as Loose).n)).toBe(Number((before[0] as Loose).n));
      // The second render's bytes were never written anywhere.
      await expect(readFile(join(scratch, again.storagePath))).rejects.toThrow();
    } finally {
      await rm(scratch, { recursive: true, force: true });
      await rm(diskPath(cert.pdfUrl as string), { force: true });
    }
  });

  test("a failed PDF persist leaves no certificate and no media row, and the ticket can retry", async () => {
    const freshTicket = await seedTicket(memberId, "TKT-PERSIST-4");
    const dir = await mkdtemp(join(tmpdir(), "alumnigrad-cert-"));
    const blocker = join(dir, "not-a-dir");
    await writeFile(blocker, "x");
    try {
      const before = await app.db.sql`SELECT COUNT(*) AS n FROM media`;
      await expect(
        issueCertificate(
          app.db,
          app.config.appSecret,
          { ticketId: freshTicket, templateId, participantName: null },
          SITE,
          undefined,
          { uploadsRoot: blocker, uploaderId: null },
        ),
      ).rejects.toThrow();
      const certs = await app.db.sql`SELECT id FROM certificates WHERE ticket_id = ${freshTicket}`;
      expect(certs.length).toBe(0);
      const afterFail = await app.db.sql`SELECT COUNT(*) AS n FROM media`;
      expect(Number((afterFail[0] as Loose).n)).toBe(Number((before[0] as Loose).n));
      // The failed attempt did not block the ticket: issuing again succeeds and persists.
      const { body } = await app.rpc("certificate.issue", { ticketId: freshTicket, templateId }, admin);
      expect(body.error).toBeUndefined();
      expect((body.result as Loose).fileMediaId).toBeTruthy();
      await rm(diskPath((body.result as Loose).pdfUrl as string), { force: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("module translation catalog (en/id)", () => {
  test("every en key has exactly one id counterpart and vice versa", () => {
    for (const domain of ["certificates", "support", "commerce"] as const) {
      const enKeys = [...MODULE_TRANSLATION_KEYS[domain]].sort();
      const idKeys = Object.keys(MODULE_TRANSLATIONS_ID[domain]).sort();
      expect(idKeys).toEqual(enKeys);
      for (const key of enKeys) {
        const id = MODULE_TRANSLATIONS_ID[domain][key] as string;
        expect(id.trim().length).toBeGreaterThan(0);
        expect(id).not.toBe(key);
        // {{placeholders}} survive translation verbatim.
        const enVars = [...key.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)].map((m) => m[1]).sort();
        const idVars = [...id.matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)].map((m) => m[1]).sort();
        expect(idVars).toEqual(enVars);
      }
    }
  });

  test("rendering with locale id uses the id translation, not the en fallback", async () => {
    for (const domain of ["certificates", "support", "commerce"] as const) {
      const t = await loadModuleTranslator(app.db, {
        locale: "id",
        defaultLocale: "id",
        domain,
        themesDir: app.config.themesDir,
        themeSlug: "default",
      });
      for (const key of MODULE_TRANSLATION_KEYS[domain]) {
        expect(t.translate(key)).toBe(MODULE_TRANSLATIONS_ID[domain][key] as string);
      }
    }
  });
});
