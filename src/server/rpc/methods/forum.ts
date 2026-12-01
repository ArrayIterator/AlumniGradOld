/**
 * `forum.*`: categories, keyset-paginated threads, posts and moderation.
 *
 * User-facing messages are English source keys rendered through the layered
 * translator (see `src/server/content/forum.ts`): DB overrides (any locale,
 * including `en`) → theme bundle → core bundle → module fallbacks → raw key.
 * The tables {@link FORUM_STRINGS} / {@link FORUM_STRINGS_ID} list every key
 * this module can emit, for `{{__ "..."}}` scanning and bundle seeding.
 */
import { audit } from "../../audit";
import {
  CURSOR_STRINGS_ID,
  createPost,
  createThread,
  FORUM_STRINGS,
  FORUM_STRINGS_ID,
  getThread,
  identityFallback,
  listCategories,
  listThreads,
  moduleTranslator,
  setThreadLocked,
} from "../../content/forum";
import { publishForumPost, publishForumThread } from "../../forum/hub";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { bool, int, optStr, str } from "../params";

type P = Record<string, unknown>;

/** Module-owned fallback dictionaries (lowest layer, below the file bundles). */
const FALLBACKS = { en: identityFallback(FORUM_STRINGS), id: { ...FORUM_STRINGS_ID, ...CURSOR_STRINGS_ID } };

/** Forum methods. */
export const forumMethods: RpcRegistry = {
  "forum.listCategories": method<P>({
    auth: "users",
    grant: "forum:read",
    module: "forum",
    handler: async (_p, ctx) => ({ items: await listCategories(ctx.db) }),
  }),

  "forum.listThreads": method<P>({
    auth: "users",
    grant: "forum:read",
    module: "forum",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "forum", FALLBACKS);
      const categoryId = optStr(p, "categoryId", 36);
      if (categoryId !== null) {
        const [category] = await ctx.db.sql`SELECT id FROM forum_categories WHERE id = ${categoryId}`;
        if (!category) {
          throw new RpcError(RPC_ERRORS.notFound, t.translate(FORUM_STRINGS.categoryNotFound));
        }
      }
      return listThreads(
        ctx.db,
        {
          categoryId: categoryId ?? undefined,
          limit: int(p, "limit", 1, 100, 20),
          cursor: optStr(p, "cursor", 512),
        },
        t,
      );
    },
  }),

  "forum.getThread": method<P>({
    auth: "users",
    grant: "forum:read",
    module: "forum",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "forum", FALLBACKS);
      const found = await getThread(
        ctx.db,
        str(p, "id", 36),
        {
          limit: int(p, "limit", 1, 100, 50),
          cursor: optStr(p, "cursor", 512),
        },
        t,
      );
      if (!found) {
        throw new RpcError(RPC_ERRORS.notFound, t.translate(FORUM_STRINGS.threadNotFound));
      }
      return found;
    },
  }),

  "forum.createThread": method<P>({
    auth: "users",
    grant: "forum:create",
    module: "forum",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "forum", FALLBACKS);
      const actor = ctx.session?.ownerId ?? "";
      const created = await createThread(
        ctx.db,
        {
          categoryId: str(p, "categoryId", 36),
          title: str(p, "title", 255),
          body: str(p, "body", 100_000, 1),
        },
        actor,
        t,
      );
      await audit(ctx.db, {
        actorUserId: actor,
        action: "forum.createThread",
        resourceType: "forum_thread",
        resourceId: created.thread.id,
        after: { categoryId: created.thread.categoryId, title: created.thread.title },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      publishForumThread(created.thread, created.post);
      return created;
    },
  }),

  "forum.createPost": method<P>({
    auth: "users",
    grant: "forum:create",
    module: "forum",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "forum", FALLBACKS);
      const actor = ctx.session?.ownerId ?? "";
      const post = await createPost(ctx.db, str(p, "threadId", 36), str(p, "body", 100_000, 1), actor, t);
      await audit(ctx.db, {
        actorUserId: actor,
        action: "forum.createPost",
        resourceType: "forum_post",
        resourceId: post.id,
        after: { threadId: post.threadId },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      const [thread] = await ctx.db.sql`SELECT category_id FROM forum_threads WHERE id = ${post.threadId}`;
      if (thread) {
        publishForumPost(post, String(thread.category_id));
      }
      return post;
    },
  }),

  "forum.lockThread": method<P>({
    auth: "users",
    grant: "forum:moderate",
    module: "forum",
    async handler(p, ctx) {
      const t = await moduleTranslator(ctx, p, "forum", FALLBACKS);
      const id = str(p, "id", 36);
      const locked = bool(p, "locked");
      const [before] = await ctx.db.sql`SELECT is_locked FROM forum_threads WHERE id = ${id}`;
      if (!before) {
        throw new RpcError(RPC_ERRORS.notFound, t.translate(FORUM_STRINGS.threadNotFound));
      }
      if (!(await setThreadLocked(ctx.db, id, locked))) {
        throw new RpcError(RPC_ERRORS.notFound, t.translate(FORUM_STRINGS.threadNotFound));
      }
      await audit(ctx.db, {
        actorUserId: ctx.session?.ownerId ?? null,
        action: "forum.lockThread",
        resourceType: "forum_thread",
        resourceId: id,
        before: { locked: Number(before.is_locked) === 1 },
        after: { locked },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return { id, locked };
    },
  }),
};

/** Readable aliases for the method names this module registers. */
export const FORUM_METHOD_NAMES = Object.keys(forumMethods);
