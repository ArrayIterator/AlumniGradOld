/**
 * Outbound email providers (SKILL §6): direct SMTP (TLS/STARTTLS) plus API drivers
 * for SendGrid, Brevo, Resend and Amazon SES, with a test-send endpoint.
 *
 * Provider configuration lives in `email_providers.config_encrypted` as AES-256-GCM
 * ciphertext (see `../auth/crypto`); the plaintext shape depends on the kind:
 * SMTP `{ host, port, secure, user, pass, from }`, API kinds `{ apiKey, from }`,
 * SES `{ accessKeyId, secretAccessKey, region, from }`. Localized templates are
 * resolved by the caller (the `Translator` in `src/shared/theme.ts`); this module
 * only transports the finished message.
 */
import { createHash, createHmac } from "node:crypto";
import { createTransport } from "nodemailer";
import { decryptSecret } from "../auth/crypto";
import type { Db } from "../db";

/** Provider kinds (`email_providers.kind`). */
export const EMAIL_KINDS = ["smtp", "resend", "sendgrid", "brevo", "ses"] as const;
/** Provider kind. */
export type EmailKind = (typeof EMAIL_KINDS)[number];

/** One `email_providers` row. */
export interface EmailProvider {
  id: string;
  kind: EmailKind;
  configEncrypted: string;
  isActive: boolean;
}

/** Loads all email providers. */
export async function listEmailProviders(db: Db): Promise<EmailProvider[]> {
  const rows: Record<string, unknown>[] = await db.sql`SELECT * FROM email_providers ORDER BY kind`;
  return rows.map((r) => ({
    id: String(r.id),
    kind: r.kind as EmailKind,
    configEncrypted: String(r.config_encrypted),
    isActive: Number(r.is_active) === 1,
  }));
}

/** A message to send. */
export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  from?: string;
}

/** Decrypts a provider's configuration JSON. */
export function providerConfig<T>(provider: EmailProvider, appSecret: string): T {
  return JSON.parse(decryptSecret(appSecret, provider.configEncrypted)) as T;
}

/** SMTP configuration. */
export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}
/** API-driver configuration (SendGrid / Brevo / Resend). */
export interface ApiConfig {
  apiKey: string;
  from: string;
}
/** Amazon SES configuration. */
export interface SesConfig {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  from: string;
}

/** Sends one message through the active provider. */
export async function sendEmail(db: Db, appSecret: string, email: OutboundEmail): Promise<string> {
  const providers = await listEmailProviders(db);
  const provider = providers.find((p) => p.isActive);
  if (!provider) throw new Error("No active email provider.");
  const from = email.from ?? providerConfig<{ from: string }>(provider, appSecret).from ?? "";
  switch (provider.kind) {
    case "smtp": {
      const config = providerConfig<SmtpConfig>(provider, appSecret);
      const transport = createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth: { user: config.user, pass: config.pass },
      });
      const info = await transport.sendMail({
        from: from || config.from,
        to: email.to,
        subject: email.subject,
        text: email.text,
        html: email.html,
      });
      return String(info.messageId ?? "smtp");
    }
    case "sendgrid":
      return sendViaApi(
        "https://api.sendgrid.com/v3/mail/send",
        providerConfig<ApiConfig>(provider, appSecret).apiKey,
        {
          personalizations: [{ to: [{ email: email.to }] }],
          from: { email: from },
          subject: email.subject,
          content: [
            { type: "text/plain", value: email.text },
            ...(email.html ? [{ type: "text/html", value: email.html }] : []),
          ],
        },
        "Bearer",
      );
    case "brevo":
      return sendViaApi(
        "https://api.brevo.com/v3/smtp/email",
        providerConfig<ApiConfig>(provider, appSecret).apiKey,
        {
          sender: { email: from },
          to: [{ email: email.to }],
          subject: email.subject,
          textContent: email.text,
          htmlContent: email.html,
        },
        "api-key",
      );
    case "resend":
      return sendViaApi(
        "https://api.resend.com/emails",
        providerConfig<ApiConfig>(provider, appSecret).apiKey,
        { from, to: email.to, subject: email.subject, text: email.text, html: email.html },
        "Bearer",
      );
    case "ses": {
      const config = providerConfig<SesConfig>(provider, appSecret);
      return sendViaSes(config, from || config.from, email);
    }
  }
}

async function sendViaApi(
  url: string,
  apiKey: string,
  body: unknown,
  scheme: "Bearer" | "api-key",
): Promise<string> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `${scheme} ${apiKey}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Email API failed: ${res.status} ${await res.text()}`);
  const data = (await res.json().catch(() => ({}))) as { id?: string; messageId?: string };
  return String(data.id ?? data.messageId ?? "api");
}

/** Signs an SES request (SigV4) and sends one message through SESv2. */
async function sendViaSes(config: SesConfig, from: string, email: OutboundEmail): Promise<string> {
  const region = config.region;
  const host = `email.${region}.amazonaws.com`;
  const url = `https://${host}/v2/email/outbound-emails`;
  const body = JSON.stringify({
    FromEmailAddress: from,
    Destination: { ToAddresses: [email.to] },
    Content: {
      Simple: {
        Subject: { Data: email.subject },
        Body: { Text: { Data: email.text }, ...(email.html ? { Html: { Data: email.html } } : {}) },
      },
    },
  });
  const now = new Date();
  const amzDate = `${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = createHash("sha256").update(body).digest("hex");
  const headers: Record<string, string> = {
    host,
    "content-type": "application/json",
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payloadHash,
  };
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map((k) => `${k}:${headers[k]}\n`)
    .join("");
  const canonicalRequest = `POST\n/v2/email/outbound-emails\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${dateStamp}/${region}/ses/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${createHash("sha256").update(canonicalRequest).digest("hex")}`;
  const hmac = (key: Buffer | string, data: string): Buffer =>
    createHmac("sha256", key).update(data).digest();
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, dateStamp), region), "ses"),
    "aws4_request",
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  const res = await fetch(url, {
    method: "POST",
    headers: {
      ...headers,
      authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body,
  });
  if (!res.ok) throw new Error(`SES failed: ${res.status} ${await res.text()}`);
  const data = (await res.json().catch(() => ({}))) as { MessageId?: string };
  return String(data.MessageId ?? "ses");
}

/**
 * Sends a localized test message through the active provider.
 * @returns the provider's message id.
 */
export async function sendTestEmail(db: Db, appSecret: string, to: string): Promise<string> {
  return sendEmail(db, appSecret, {
    to,
    subject: "AlumniGrad test email",
    text: "This is a test email from AlumniGrad. Your email provider is configured correctly.",
  });
}
