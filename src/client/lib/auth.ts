/**
 * Sign-in / sign-out flows for the production client.
 *
 * MFA is enforced in the client before any session exists: for staff
 * (`users`) the flow first probes `auth.mfaRequired` — when the account has a
 * confirmed TOTP enrolment the password is never submitted to `auth.login`
 * (that would mint a session without a second factor) and the second step
 * calls `auth.loginMfa` instead. Members (`members`) have no second factor,
 * so they always go through `auth.login`. Sessions stay isolated per scope:
 * every call carries exactly one scope and its cookie.
 */
import { callRpc, loadSession, type SessionAccount, type SessionPayload, type SessionScope } from "./rpc";

/** Outcome of {@link signIn}: either the second factor is required, or a live session. */
export type SignInResult =
  | { mfaRequired: true; account: null; csrfToken: null }
  | { mfaRequired: false; account: SessionAccount; csrfToken: string };

/**
 * Signs in with an identifier and password.
 * @param scope - `users` (staff panel) or `members` (portal).
 * @param login - email, or username for `users`; matched case-insensitively.
 * @param password - account password.
 * @param code - second-factor code; required when the account has TOTP and
 *   this is the second step. A 6-digit TOTP code or an 8-character backup code.
 * @param fetchImpl - fetch implementation (defaults to the global one; injectable for tests).
 * @returns `{ mfaRequired: true }` when the staff account needs a second
 *   factor and no code was given yet (no session is created in that case),
 *   otherwise the signed-in account and its CSRF token.
 * @throws {@link RpcError} on invalid credentials, rate limiting, or an invalid second factor.
 */
export async function signIn(
  scope: SessionScope,
  login: string,
  password: string,
  code?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SignInResult> {
  const normalized = login.trim().toLowerCase();
  if (scope === "users") {
    const probe = await callRpc<{ required: boolean }>(
      "auth.mfaRequired",
      { login: normalized },
      undefined,
      fetchImpl,
    );
    if (probe.required) {
      if (code === undefined) {
        return { mfaRequired: true, account: null, csrfToken: null };
      }
      await callRpc<{ csrfToken: string; expiresAt: string }>(
        "auth.loginMfa",
        { scope, login: normalized, password, code },
        undefined,
        fetchImpl,
      );
      // `auth.loginMfa` returns no account, so re-read the session it minted.
      const session = await loadSession(scope, fetchImpl);
      if (session?.account === null || session?.account === undefined) {
        throw new Error("MFA sign-in succeeded but no session was returned");
      }
      return { mfaRequired: false, account: session.account, csrfToken: session.csrfToken };
    }
  }
  const result = await callRpc<SessionPayload>(
    "auth.login",
    { scope, login: normalized, password },
    undefined,
    fetchImpl,
  );
  if (result.account === null) {
    throw new Error("Sign-in succeeded but no account was returned");
  }
  return { mfaRequired: false, account: result.account, csrfToken: result.csrfToken };
}

/**
 * Signs out of one scope (revokes the session server-side and clears its cookie).
 * @param scope - scope to sign out of; the other scope's session is untouched.
 * @param csrfToken - session CSRF token; `auth.logout` rejects without a match.
 * @param fetchImpl - fetch implementation (defaults to the global one; injectable for tests).
 */
export async function signOut(
  scope: SessionScope,
  csrfToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  await callRpc<{ ok: boolean }>("auth.logout", { scope }, csrfToken, fetchImpl);
}
