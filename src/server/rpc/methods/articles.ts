/** `article.*`: editorial CRUD. Publishing requires `article:publish`; others may only draft or submit. */
import { audit } from "../../audit";
import { hasGrant } from "../../auth/rbac";
import {
  ARTICLE_STATUSES,
  ARTICLE_TYPES,
  type ArticleInput,
  getArticle,
  listArticles,
  saveArticle,
  slugTaken,
} from "../../content/articles";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { bool, oneOf, optStr, paging, slug, str } from "../params";

type P = Record<string, unknown>;

const PUBLISHING = new Set(["published", "scheduled"]);

function readInput(p: P): ArticleInput {
  const publishedAt = optStr(p, "publishedAt", 40);
  if (publishedAt !== null && Number.isNaN(Date.parse(publishedAt))) {
    throw new RpcError(RPC_ERRORS.invalidParams, "Invalid params: publishedAt must be an ISO date", {
      field: "publishedAt",
    });
  }
  const rawCanonical = optStr(p, "canonicalUrl", 500);
  const parsedCanonical = rawCanonical === null ? null : URL.parse(rawCanonical);
  const canonicalUrl = parsedCanonical?.href ?? null;
  if (
    rawCanonical !== null &&
    (!parsedCanonical || !/^https?:$/.test(parsedCanonical.protocol) || parsedCanonical.href.length > 500)
  ) {
    throw new RpcError(RPC_ERRORS.invalidParams, "Invalid params: canonicalUrl must be absolute", {
      field: "canonicalUrl",
    });
  }
  const status = oneOf(p, "status", ARTICLE_STATUSES, "draft");
  if (status === "scheduled" && publishedAt === null) {
    throw new RpcError(RPC_ERRORS.invalidParams, "Invalid params: scheduled articles need publishedAt", {
      field: "publishedAt",
    });
  }
  return {
    type: oneOf(p, "type", ARTICLE_TYPES),
    title: str(p, "title", 255),
    slug: slug(p),
    excerpt: optStr(p, "excerpt", 2000),
    body: str(p, "body", 1_000_000, 0),
    status,
    seoTitle: optStr(p, "seoTitle", 160),
    seoDescription: optStr(p, "seoDescription", 320),
    canonicalUrl,
    noindex: bool(p, "noindex", false),
    publishedAt,
  };
}

/** Article methods. */
export const articleMethods: RpcRegistry = {
  "article.list": method<P>({
    auth: "users",
    grant: "article:read",
    async handler(p, ctx) {
      const { limit, offset } = paging(p);
      return listArticles(ctx.db, {
        type: p.type === undefined ? undefined : oneOf(p, "type", ARTICLE_TYPES),
        status: p.status === undefined ? undefined : oneOf(p, "status", ARTICLE_STATUSES),
        limit,
        offset,
      });
    },
  }),

  "article.get": method<P>({
    auth: "users",
    grant: "article:read",
    async handler(p, ctx) {
      const article = await getArticle(ctx.db, str(p, "id", 36));
      if (!article) {
        throw new RpcError(RPC_ERRORS.notFound, "Article not found");
      }
      return article;
    },
  }),

  "article.save": method<P>({
    auth: "users",
    grant: "article:create",
    async handler(p, ctx) {
      const actor = ctx.session?.ownerId ?? "";
      const id = p.id === undefined || p.id === null ? null : str(p, "id", 36);
      const input = readInput(p);
      const before = id ? await getArticle(ctx.db, id) : null;
      if (id && !before) {
        throw new RpcError(RPC_ERRORS.notFound, "Article not found");
      }
      if (before && !hasGrant(ctx.grants, "article:update")) {
        throw new RpcError(RPC_ERRORS.forbidden, "Missing grant: article:update");
      }
      if (before && before.authorId !== actor && !hasGrant(ctx.grants, "article:publish")) {
        throw new RpcError(RPC_ERRORS.forbidden, "You can only edit your own articles");
      }
      const publishingChange =
        PUBLISHING.has(input.status) || (before !== null && PUBLISHING.has(before.status));
      if (publishingChange && !hasGrant(ctx.grants, "article:publish")) {
        throw new RpcError(RPC_ERRORS.forbidden, "Missing grant: article:publish");
      }
      if (input.status === "trash" && !hasGrant(ctx.grants, "article:delete")) {
        throw new RpcError(RPC_ERRORS.forbidden, "Missing grant: article:delete");
      }
      if (await slugTaken(ctx.db, input.type, input.slug, id)) {
        throw new RpcError(RPC_ERRORS.conflict, "Slug already in use", { field: "slug" });
      }
      const saved = await saveArticle(ctx.db, id, input, actor);
      await audit(ctx.db, {
        actorUserId: actor,
        action: id ? "article.update" : "article.create",
        resourceType: "article",
        resourceId: saved.id,
        before: before ? { title: before.title, slug: before.slug, status: before.status } : undefined,
        after: { title: saved.title, slug: saved.slug, status: saved.status },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return saved;
    },
  }),
};
