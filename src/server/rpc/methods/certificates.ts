/**
 * `certificate.*`: issue, list, verify and fetch certificates.
 *
 * Certificates are issued from valid QR tickets against a
 * `certificate_templates` canvas layout; the PDF is rendered server-side with
 * `pdf-lib` (A4 landscape, embedded Helvetica, a real QR code of the
 * verification URL — never a placeholder) and persisted to `media`
 * (`priv/YYYY/MM/DD/documents/<uuidv7>.pdf`, linked via
 * `certificates.file_media_id`); private PDFs are served only through the
 * existing `/attachments/*` signed-URL path (`media.sign` mints the `?key=`).
 * Verification is public and recomputes the HMAC-SHA256 over the stored row
 * with the server `appSecret` when a signature is supplied, so a forged number
 * or tampered row fails.
 *
 * Security invariants: only staff with `certificate:read` / `certificate:create`
 * can list, fetch or issue; `certificate.verify` is public but reveals nothing
 * beyond `valid: false` for unknown or revoked numbers.
 */
import { audit } from "../../audit";
import {
  getCertificate,
  getCertificateByNumber,
  issueCertificate,
  listCertificates,
  verifyCertificate,
} from "../../content/certificates";
import { callerLocale, loadModuleTranslator, msg } from "../../content/i18n";
import { defaultUploadsRoot } from "../../upload/http";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { int, optStr, str } from "../params";

type P = Record<string, unknown>;

/** Certificates methods. */
export const certificateMethods: RpcRegistry = {
  "certificate.list": method<P>({
    auth: "users",
    grant: "certificate:read",
    module: "certificates",
    async handler(p, ctx) {
      const t = await loadModuleTranslator(ctx.db, {
        locale: await callerLocale(ctx.db, "users", ctx.session?.ownerId ?? "", ctx.site.defaultLocale),
        defaultLocale: ctx.site.defaultLocale,
        domain: "certificates",
        themesDir: ctx.config.themesDir,
        themeSlug: ctx.site.activeTheme,
      });
      return listCertificates(
        ctx.db,
        ctx.config.appSecret,
        {
          limit: int(p, "limit", 1, 100, 20),
          cursor: optStr(p, "cursor", 2048),
          eventId: optStr(p, "eventId", 36) ?? undefined,
          templateId: optStr(p, "templateId", 36) ?? undefined,
          revoked:
            p.revoked === undefined || p.revoked === null
              ? undefined
              : typeof p.revoked === "boolean"
                ? p.revoked
                : undefined,
        },
        t,
      );
    },
  }),

  "certificate.issue": method<P>({
    auth: "users",
    grant: "certificate:create",
    module: "certificates",
    async handler(p, ctx) {
      const t = await loadModuleTranslator(ctx.db, {
        locale: await callerLocale(ctx.db, "users", ctx.session?.ownerId ?? "", ctx.site.defaultLocale),
        defaultLocale: ctx.site.defaultLocale,
        domain: "certificates",
        themesDir: ctx.config.themesDir,
        themeSlug: ctx.site.activeTheme,
      });
      const { certificate, pdf } = await issueCertificate(
        ctx.db,
        ctx.config.appSecret,
        {
          ticketId: str(p, "ticketId", 36),
          templateId: str(p, "templateId", 36),
          participantName: optStr(p, "participantName", 160),
        },
        ctx.site.siteUrl,
        t,
        {
          uploadsRoot: defaultUploadsRoot(ctx.config.databaseUrl),
          uploaderId: ctx.session?.ownerId ?? null,
        },
      );
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "certificate.issue",
        resourceType: "certificate",
        resourceId: certificate.id,
        after: { certNumber: certificate.certNumber, ticketId: certificate.ticketId },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return { ...certificate, pdfBase64: Buffer.from(pdf).toString("base64"), pdfBytes: pdf.length };
    },
  }),

  "certificate.verify": method<P>({
    auth: "public",
    module: "certificates",
    async handler(p, ctx) {
      return verifyCertificate(
        ctx.db,
        ctx.config.appSecret,
        str(p, "certNo", 40),
        optStr(p, "signature", 128),
      );
    },
  }),

  "certificate.get": method<P>({
    auth: "users",
    grant: "certificate:read",
    module: "certificates",
    async handler(p, ctx) {
      const t = await loadModuleTranslator(ctx.db, {
        locale: await callerLocale(ctx.db, "users", ctx.session?.ownerId ?? "", ctx.site.defaultLocale),
        defaultLocale: ctx.site.defaultLocale,
        domain: "certificates",
        themesDir: ctx.config.themesDir,
        themeSlug: ctx.site.activeTheme,
      });
      const id = optStr(p, "id", 36);
      const certNo = optStr(p, "certNo", 40);
      const cert = id
        ? await getCertificate(ctx.db, ctx.config.appSecret, id)
        : certNo
          ? await getCertificateByNumber(ctx.db, ctx.config.appSecret, certNo)
          : null;
      if (!cert && !id && !certNo) {
        throw new RpcError(RPC_ERRORS.invalidParams, msg(t, "Invalid params: id or certNo is required"), {
          field: "id",
        });
      }
      if (!cert) {
        throw new RpcError(RPC_ERRORS.notFound, msg(t, "Certificate not found"));
      }
      return cert;
    },
  }),
};
