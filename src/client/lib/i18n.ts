/**
 * Client-side gettext lookup for the strings the login UI renders.
 *
 * The client shell has no Handlebars runtime, so the login form carries its
 * own copy of the strings it needs, keyed by the English source string
 * (gettext style). The copy is deliberate, not an accident: the core bundles
 * (`locales/*.json`) must stay out of the static import graph from
 * `server.ts` — Vercel's file tracing would otherwise pull them into the
 * function bundle, which `tests/server/vercel.test.ts` forbids (they are
 * runtime-read assets covered by `vercel.json` `includeFiles`). A dynamic
 * `import()` would dodge the tracer but leave the browser fetching JSON
 * that no route serves, and would make every lookup async; the table below
 * keeps `translate()` synchronous instead. Parity with the bundles is
 * enforced by `tests/server/login.test.tsx`: every key here must exist in
 * `locales/en.json` and `locales/id.json` with exactly these values.
 */

/**
 * Login UI strings per locale (ISO 639-1), keyed by the English source string.
 * Keep in sync with `locales/en.json` / `locales/id.json` — the login suite fails otherwise.
 */
export const CLIENT_STRINGS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  en: {
    "Alumni & staff sign-in": "Alumni & staff sign-in",
    "Back to home": "Back to home",
    "Email or username": "Email or username",
    "Enter the 6-digit code from your authenticator app.":
      "Enter the 6-digit code from your authenticator app.",
    "Enter the 6-digit verification code.": "Enter the 6-digit verification code.",
    "Enter your email or username.": "Enter your email or username.",
    "Enter your password.": "Enter your password.",
    "Incorrect email or username, or password.": "Incorrect email or username, or password.",
    "Member login": "Member login",
    Password: "Password",
    "Sign in": "Sign in",
    "Sign out": "Sign out",
    "Signing in…": "Signing in…",
    "Something went wrong. Please try again.": "Something went wrong. Please try again.",
    "Too many sign-in attempts. Try again later.": "Too many sign-in attempts. Try again later.",
    "Use a different account": "Use a different account",
    "Verification code": "Verification code",
  },
  id: {
    "Alumni & staff sign-in": "Masuk alumni & staf",
    "Back to home": "Kembali ke beranda",
    "Email or username": "Email atau nama pengguna",
    "Enter the 6-digit code from your authenticator app.":
      "Masukkan kode 6 digit dari aplikasi authenticator Anda.",
    "Enter the 6-digit verification code.": "Masukkan kode verifikasi 6 digit.",
    "Enter your email or username.": "Masukkan email atau nama pengguna Anda.",
    "Enter your password.": "Masukkan kata sandi Anda.",
    "Incorrect email or username, or password.": "Email atau nama pengguna, atau kata sandi salah.",
    "Member login": "Masuk anggota",
    Password: "Kata sandi",
    "Sign in": "Masuk",
    "Sign out": "Keluar",
    "Signing in…": "Memproses masuk…",
    "Something went wrong. Please try again.": "Terjadi kesalahan. Silakan coba lagi.",
    "Too many sign-in attempts. Try again later.": "Terlalu banyak percobaan masuk. Coba lagi nanti.",
    "Use a different account": "Gunakan akun lain",
    "Verification code": "Kode verifikasi",
  },
};

/**
 * Translates one login UI string.
 * @param locale - effective locale (ISO 639-1), e.g. `id`.
 * @param key - English source string, exactly as it appears in `locales/en.json`.
 * @param vars - optional `{{name}}` interpolations.
 * @returns the translation, the English source, or the key itself when neither exists.
 */
export function translate(locale: string, key: string, vars?: Readonly<Record<string, string>>): string {
  const raw = CLIENT_STRINGS[locale]?.[key] ?? CLIENT_STRINGS.en?.[key] ?? key;
  if (vars === undefined) {
    return raw;
  }
  return raw.replace(/\{\{(\w+)\}\}/g, (match, name: string) => vars[name] ?? match);
}
