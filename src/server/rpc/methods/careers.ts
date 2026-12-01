/** `job.*`, `business.*` and `mentorship.*`: careers module (job board, business directory, mentorship). */
import { audit } from "../../audit";
import {
  createJob,
  EMPLOYMENT_TYPES,
  getJob,
  JOB_STATUSES,
  listBusinesses,
  listJobs,
  listMentorships,
  requestMentorship,
  translateModuleMessage,
} from "../../content/careers";
import { method, RPC_ERRORS, RpcError, type RpcRegistry } from "../core";
import { int, oneOf, optStr, paging, str } from "../params";

type P = Record<string, unknown>;

/** Careers methods. */
export const careerMethods: RpcRegistry = {
  "job.list": method<P>({
    auth: "users",
    grant: "job:read",
    module: "careers",
    async handler(p, ctx) {
      const limit = int(p, "limit", 1, 100, 20);
      return listJobs(ctx.db, {
        location: optStr(p, "location", 160) ?? undefined,
        employmentType:
          p.employmentType === undefined ? undefined : oneOf(p, "employmentType", EMPLOYMENT_TYPES),
        status: p.status === undefined ? undefined : oneOf(p, "status", JOB_STATUSES),
        limit,
        cursor: optStr(p, "cursor", 512),
        locale: ctx.site.defaultLocale,
      });
    },
  }),

  "job.get": method<P>({
    auth: "users",
    grant: "job:read",
    module: "careers",
    async handler(p, ctx) {
      const job = await getJob(ctx.db, str(p, "id", 36));
      if (!job) {
        throw new RpcError(
          RPC_ERRORS.notFound,
          await translateModuleMessage(ctx.db, "careers.job.notFound", ctx.site.defaultLocale),
        );
      }
      return job;
    },
  }),

  "job.create": method<P>({
    auth: "users",
    grant: "job:create",
    module: "careers",
    async handler(p, ctx) {
      const actor = ctx.session?.ownerId ?? "";
      const job = await createJob(
        ctx.db,
        {
          title: str(p, "title", 255),
          company: str(p, "company", 160),
          location: optStr(p, "location", 160),
          employmentType: oneOf(p, "employmentType", EMPLOYMENT_TYPES),
        },
        actor,
        ctx.site.defaultLocale,
      );
      await audit(ctx.db, {
        actorUserId: actor,
        action: "job.create",
        resourceType: "job",
        resourceId: job.id,
        after: { title: job.title, company: job.company },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return job;
    },
  }),

  "business.list": method<P>({
    auth: "users",
    grant: "business:read",
    module: "careers",
    async handler(p, ctx) {
      const { limit, offset } = paging(p);
      return listBusinesses(ctx.db, {
        category: optStr(p, "category", 80) ?? undefined,
        city: optStr(p, "city", 120) ?? undefined,
        limit,
        offset,
      });
    },
  }),

  "mentorship.request": method<P>({
    auth: "users",
    grant: "mentorship:create",
    module: "careers",
    async handler(p, ctx) {
      const menteeId = ctx.session?.ownerId ?? "";
      const mentorship = await requestMentorship(
        ctx.db,
        str(p, "mentorId", 36),
        menteeId,
        ctx.site.defaultLocale,
      );
      await audit(ctx.db, {
        actorUserId: menteeId,
        action: "mentorship.request",
        resourceType: "mentorship",
        resourceId: mentorship.id,
        after: { mentorId: mentorship.mentorId, menteeId },
        correlationId: ctx.correlationId,
        ip: ctx.ip,
      });
      return mentorship;
    },
  }),

  "mentorship.list": method<P>({
    auth: "users",
    grant: "mentorship:read",
    module: "careers",
    async handler(p, ctx) {
      const { limit, offset } = paging(p);
      const viewerId = ctx.session?.ownerId ?? "";
      return listMentorships(ctx.db, viewerId, ctx.grants.has("*"), limit, offset);
    },
  }),
};
