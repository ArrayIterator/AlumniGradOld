/** `oauth.*`: the built-in OAuth 2.0 authorization server (authorize + token + revoke). */
import {
  clientCredentialsToken,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  getOAuthClient,
  issueAuthorizationCode,
  revokeToken,
} from "../../auth/oauth";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { oneOf, optStr, str } from "../params";

type P = Record<string, unknown>;

/** OAuth methods. */
export const oauthMethods: RpcRegistry = {
  "oauth.authorize": method<P>({
    auth: "users",
    async handler(p, ctx) {
      const ownerId = ctx.session?.ownerId;
      if (!ownerId) {
        throw new RpcError(RPC_ERRORS.unauthenticated, "Authentication required");
      }
      const client = await getOAuthClient(ctx.db, str(p, "clientId", 64));
      if (!client) {
        throw new RpcError(RPC_ERRORS.notFound, "Unknown client");
      }
      if (!client.grantTypes.includes("authorization_code")) {
        throw new RpcError(RPC_ERRORS.invalidParams, "Client does not support authorization_code");
      }
      // Trusted clients skip the consent screen; untrusted clients require explicit consent.
      if (!client.isTrusted && p.consent !== true) {
        throw new RpcError(RPC_ERRORS.confirmationRequired, "Consent is required for this client");
      }
      const code = await issueAuthorizationCode(ctx.db, client, {
        scope: "users",
        ownerId,
        redirectUri: str(p, "redirectUri", 500),
        scopes: Array.isArray(p.scopes) ? (p.scopes as string[]) : [],
        codeChallenge: optStr(p, "codeChallenge", 128),
        codeChallengeMethod: optStr(p, "codeChallengeMethod", 16),
      });
      return { code: code.code, expiresAt: code.expiresAt.toISOString() };
    },
  }),

  "oauth.token": method<P>({
    auth: "public",
    async handler(p, ctx) {
      const grant = oneOf(p, "grantType", ["authorization_code", "client_credentials", "refresh_token"]);
      if (grant === "authorization_code") {
        const pair = await exchangeAuthorizationCode(
          ctx.db,
          str(p, "clientId", 64),
          str(p, "code", 64),
          optStr(p, "codeVerifier", 128),
          str(p, "redirectUri", 500),
        );
        if (!pair) {
          throw new RpcError(RPC_ERRORS.invalidParams, "Invalid or expired authorization code");
        }
        return pair;
      }
      if (grant === "client_credentials") {
        const pair = await clientCredentialsToken(
          ctx.db,
          str(p, "clientId", 64),
          typeof p.clientSecret === "string" ? p.clientSecret : "",
          Array.isArray(p.scopes) ? (p.scopes as string[]) : [],
        );
        if (!pair) {
          throw new RpcError(RPC_ERRORS.unauthenticated, "Invalid client credentials");
        }
        return pair;
      }
      const pair = await exchangeRefreshToken(ctx.db, str(p, "clientId", 64), str(p, "refreshToken", 64));
      if (!pair) {
        throw new RpcError(RPC_ERRORS.invalidParams, "Invalid or expired refresh token");
      }
      return pair;
    },
  }),

  "oauth.revoke": method<P>({
    auth: "public",
    async handler(p, ctx) {
      await revokeToken(ctx.db, str(p, "token", 64));
      return { ok: true };
    },
  }),
};
