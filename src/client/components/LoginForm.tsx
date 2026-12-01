/**
 * Sign-in form for the member portal (`/portal/login`, scope `members`) and
 * the staff panel (`/login`, scope `users`).
 *
 * One submit signs the account in through {@link signIn}: staff accounts with
 * a confirmed TOTP enrolment get a second step for the authenticator code
 * (6-digit TOTP or 8-character backup code) instead of a session. On success
 * the session is stored and the browser navigates to the area home — the
 * unauthenticated gate renders this form inline, so a sign-in page never
 * links to itself.
 */
import { type FormEvent, useState } from "react";
import { signIn } from "../lib/auth";
import { translate } from "../lib/i18n";
import { RpcError, type SessionScope } from "../lib/rpc";
import { useClientStore } from "../lib/store";

/** Props for {@link LoginForm}. */
export interface LoginFormProps {
  /** Identity scope: `members` for the portal, `users` for the staff panel. */
  scope: SessionScope;
  /** Where a successful sign-in navigates to (portal / panel home). */
  homeHref: string;
}

/** Form step: credentials first, then the second factor when the account needs one. */
type LoginStep = "credentials" | "mfa";

/**
 * Maps a sign-in failure to a localized message (the server never reveals
 * whether the identifier or the password was wrong).
 * @param error - thrown value from {@link signIn}.
 * @param step - step the failure happened on (invalid params on the MFA step
 *   means the code, on the credentials step it means the form itself).
 * @param locale - effective locale (ISO 639-1).
 */
export function loginErrorMessage(error: unknown, step: LoginStep, locale: string): string {
  const t = (key: string): string => translate(locale, key);
  if (error instanceof RpcError) {
    if (error.code === -32001) {
      return t("Incorrect email or username, or password.");
    }
    if (error.code === -32029) {
      return t("Too many sign-in attempts. Try again later.");
    }
    if (error.code === -32602 && step === "mfa") {
      return t("Enter the 6-digit verification code.");
    }
  }
  return t("Something went wrong. Please try again.");
}

/** Sign-in form. */
export function LoginForm({ scope, homeHref }: LoginFormProps) {
  const locale = useClientStore((s) => s.locale.locale);
  const setSession = useClientStore((s) => s.setSession);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<LoginStep>("credentials");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = (key: string): string => translate(locale, key);
  const title = scope === "members" ? t("Member login") : t("Alumni & staff sign-in");

  /** Submits the current step; on success stores the session and leaves for the area home. */
  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (busy) {
      return;
    }
    if (step === "credentials") {
      if (login.trim() === "") {
        return setError(t("Enter your email or username."));
      }
      if (password === "") {
        return setError(t("Enter your password."));
      }
    } else if (code.trim() === "") {
      return setError(t("Enter the 6-digit verification code."));
    }
    setBusy(true);
    setError(null);
    try {
      const result = await signIn(scope, login, password, step === "mfa" ? code.trim() : undefined);
      if (result.mfaRequired) {
        setStep("mfa");
        return;
      }
      setSession(result.account, result.csrfToken);
      if (typeof window !== "undefined") {
        window.location.assign(homeHref);
      }
    } catch (caught) {
      setError(loginErrorMessage(caught, step, locale));
    } finally {
      setBusy(false);
    }
  }

  /** Returns from the second-factor step to the credentials step. */
  function backToCredentials(): void {
    setStep("credentials");
    setCode("");
    setError(null);
  }

  return (
    <main>
      <h1>{title}</h1>
      {step === "mfa" ? <p>{t("Enter the 6-digit code from your authenticator app.")}</p> : null}
      <form onSubmit={onSubmit}>
        {step === "credentials" ? (
          <>
            <label htmlFor="login-identifier">{t("Email or username")}</label>
            <input
              id="login-identifier"
              name="login"
              type="text"
              autoComplete="username"
              value={login}
              onChange={(event) => setLogin(event.currentTarget.value)}
              disabled={busy}
              required
            />
            <label htmlFor="login-password">{t("Password")}</label>
            <input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.currentTarget.value)}
              disabled={busy}
              required
            />
          </>
        ) : (
          <>
            <label htmlFor="login-code">{t("Verification code")}</label>
            <input
              id="login-code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(event) => setCode(event.currentTarget.value)}
              disabled={busy}
              required
            />
          </>
        )}
        {error !== null ? <p role="alert">{error}</p> : null}
        <button type="submit" disabled={busy}>
          {busy ? t("Signing in…") : t("Sign in")}
        </button>
        {step === "mfa" ? (
          <button type="button" onClick={backToCredentials} disabled={busy}>
            {t("Use a different account")}
          </button>
        ) : null}
      </form>
      <p>
        <a href="/">{t("Back to home")}</a>
      </p>
    </main>
  );
}
