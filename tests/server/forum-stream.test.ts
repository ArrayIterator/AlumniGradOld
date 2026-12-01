/**
 * SSE forum notifications tests (`GET /api/forum/stream`, SKILL §7).
 *
 * Covers the HTTP handler end-to-end over the real app pipeline (auth,
 * module gate, filters, replay) plus the hub core and the client
 * subscription in isolation. Streams are opened through `bootApp()`'s fetch,
 * so the handler, the RPC publishers and the hub are exercised together.
 *
 * Note: a live `EventSource` round-trip is not asserted here — Bun's test
 * runner cannot drive a browser `EventSource`. The client module is instead
 * tested with a fake `EventSource`, and the server stream is consumed with a
 * `ReadableStream` reader, which is the same transport.
 */
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { subscribeForumStream } from "../../src/client/lib/forum-stream";
import { createMember } from "../../src/server/accounts";
import { createSession } from "../../src/server/auth/sessions";
import { type Db, newId } from "../../src/server/db";
import {
  createForumHub,
  encodeForumEvent,
  type ForumStreamEvent,
  forumHub,
} from "../../src/server/forum/hub";
import { bootApp, PASSWORD } from "./helpers";

// biome-ignore lint/suspicious/noExplicitAny: assertions drill into arbitrary result shapes.
type Loose = any;
type Auth = { cookie: string; csrf: string };

let db: Db;
let rpc: Awaited<ReturnType<typeof bootApp>>["rpc"];
let get: Awaited<ReturnType<typeof bootApp>>["get"];
let userId: Awaited<ReturnType<typeof bootApp>>["userId"];
let site: Awaited<ReturnType<typeof bootApp>>["site"];
let admin: Auth;
let plainUser: Auth;
let member: Auth;
let categoryId: string;
let otherCategoryId: string;
let threadId: string;
let otherThreadId: string;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** One parsed SSE frame. */
interface SseFrame {
  id: number | null;
  event: string | null;
  data: Loose;
}

/**
 * Background pump for one open stream: a single `read()` loop appends frames
 * to a list, so tests never race concurrent reads. `take()` returns frames
 * received since the last `take()`.
 */
class Tap {
  private frames: SseFrame[] = [];
  private cursor = 0;
  private buffer = "";
  private done = false;

  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {
    void this.pump();
  }

  /** Frames received since the last `take()`. */
  take(): SseFrame[] {
    const out = this.frames.slice(this.cursor);
    this.cursor = this.frames.length;
    return out;
  }

  /** Waits until a newly received frame matches, or the timeout elapses. */
  async waitFor(predicate: (frame: SseFrame) => boolean, timeoutMs = 2000): Promise<SseFrame[]> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const fresh = this.take();
      if (fresh.some(predicate)) {
        return fresh;
      }
      if (this.done) {
        return fresh;
      }
      await sleep(25);
    }
    return this.take();
  }

  /** Waits `ms`, then returns frames received since the last `take()`. */
  async waitQuiet(ms: number): Promise<SseFrame[]> {
    await sleep(ms);
    return this.take();
  }

  /** Cancels the stream (unsubscribes server-side) and stops the pump. */
  async cancel(): Promise<void> {
    try {
      await this.reader.cancel();
    } catch {
      // Already closed.
    }
  }

  private drain(text: string): void {
    this.buffer += text;
    let idx = this.buffer.indexOf("\n\n");
    while (idx >= 0) {
      const raw = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 2);
      let id: number | null = null;
      let event: string | null = null;
      let data: Loose = null;
      for (const line of raw.split("\n")) {
        if (line.startsWith("id: ")) {
          id = Number.parseInt(line.slice(4), 10);
        } else if (line.startsWith("event: ")) {
          event = line.slice(7);
        } else if (line.startsWith("data: ")) {
          try {
            data = JSON.parse(line.slice(6));
          } catch {
            data = line.slice(6);
          }
        }
      }
      this.frames.push({ id, event, data });
      idx = this.buffer.indexOf("\n\n");
    }
  }

  private async pump(): Promise<void> {
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await this.reader.read();
        if (done) {
          break;
        }
        if (value) {
          this.drain(decoder.decode(value, { stream: true }));
        }
      }
    } catch {
      // Cancelled.
    } finally {
      this.done = true;
    }
  }
}

/** Open taps that must be cancelled after each test (no leaked subscribers). */
let taps: Tap[] = [];

afterEach(async () => {
  for (const tap of taps) {
    await tap.cancel();
  }
  taps = [];
});

async function openStream(
  cookie: string | undefined,
  query = "",
  extraHeaders: Record<string, string> = {},
): Promise<{ res: Response; tap: Tap | null }> {
  const res = await get(`/api/forum/stream${query}`, {
    headers: {
      accept: "text/event-stream",
      ...(cookie ? { cookie } : {}),
      ...extraHeaders,
    },
  });
  if (res.status !== 200 || !res.body) {
    return { res, tap: null };
  }
  const tap = new Tap(res.body.getReader());
  taps.push(tap);
  return { res, tap };
}

async function createThreadViaRpc(title: string, category: string): Promise<string> {
  const created = await rpc(
    "forum.createThread",
    { categoryId: category, title, body: `Opening ${title}` },
    admin,
  );
  expect(created.body.error).toBeUndefined();
  return created.body.result.thread.id as string;
}

async function createPostViaRpc(thread: string, body: string): Promise<string> {
  const created = await rpc("forum.createPost", { threadId: thread, body }, admin);
  expect(created.body.error).toBeUndefined();
  return created.body.result.id as string;
}

beforeAll(async () => {
  const app = await bootApp();
  db = app.db;
  rpc = app.rpc;
  get = app.get;
  userId = app.userId;
  site = app.site;
  const adminId = await userId("root", ["superadmin"]);
  const plainId = await userId("plain", ["user"]);
  const memberId = await createMember(
    db,
    {
      email: "member@ext.example",
      displayName: "Member",
      organization: null,
      password: PASSWORD,
      status: "active",
    },
    site,
  );
  const session = async (scope: "users" | "members", ownerId: string): Promise<Auth> => {
    const { token, session: s } = await createSession(db, scope, ownerId, {
      ip: "127.0.0.1",
      userAgent: "test",
    });
    return { cookie: `${scope === "users" ? "ag_user" : "ag_member"}=${token}`, csrf: s.csrfToken };
  };
  admin = await session("users", adminId);
  plainUser = await session("users", plainId);
  member = await session("members", memberId);
  categoryId = newId();
  otherCategoryId = newId();
  await db.sql`INSERT INTO forum_categories (id, name, position) VALUES (${categoryId}, 'General', 1)`;
  await db.sql`INSERT INTO forum_categories (id, name, position) VALUES (${otherCategoryId}, 'Off-topic', 2)`;
  threadId = await createThreadViaRpc("Welcome", categoryId);
  otherThreadId = await createThreadViaRpc("Random", otherCategoryId);
});

describe("forum stream auth and gating", () => {
  test("anonymous callers are rejected with 401", async () => {
    const { res } = await openStream(undefined);
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  test("members are rejected with 403 and never see forum posts", async () => {
    const { res } = await openStream(member.cookie);
    expect(res.status).toBe(403);
  });

  test("users without forum:read are rejected with 403", async () => {
    const { res } = await openStream(plainUser.cookie);
    expect(res.status).toBe(403);
  });

  test("unknown thread and category filters are 404", async () => {
    const badThread = await openStream(admin.cookie, `?threadId=${newId()}`);
    expect(badThread.res.status).toBe(404);
    const badCategory = await openStream(admin.cookie, `?categoryId=${newId()}`);
    expect(badCategory.res.status).toBe(404);
  });

  test("disabled forum module is 503", async () => {
    const app = await bootApp();
    const adminId = await app.userId("root2", ["superadmin"]);
    const { token, session: s } = await createSession(app.db, "users", adminId, {
      ip: "127.0.0.1",
      userAgent: "test",
    });
    const auth = { cookie: `ag_user=${token}`, csrf: s.csrfToken };
    const off = await app.rpc("module.toggle", { key: "forum", enabled: false }, auth);
    expect(off.body.error).toBeUndefined();
    const res = await app.get("/api/forum/stream", {
      headers: { accept: "text/event-stream", cookie: auth.cookie },
    });
    expect(res.status).toBe(503);
  });
});

describe("forum stream delivery", () => {
  test("admin opens a stream and receives a connected frame", async () => {
    const { res, tap } = await openStream(admin.cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(tap).not.toBeNull();
    const frames = await tap?.waitFor((f) => f.event === "connected");
    expect(frames?.[0]?.event).toBe("connected");
    expect(frames?.[0]?.data.scope).toBe("users");
  });

  test("subscriber receives a new post event published via RPC", async () => {
    const { tap } = await openStream(admin.cookie);
    expect(tap).not.toBeNull();
    await tap?.waitFor((f) => f.event === "connected");
    const postId = await createPostViaRpc(threadId, "Hello from the stream test");
    const frames = await tap?.waitFor((f) => f.event === "forum.post" && f.data.post.id === postId);
    const post = frames?.find((f) => f.event === "forum.post");
    expect(post).toBeDefined();
    expect(post?.data.post.body).toContain("Hello from the stream test");
    expect(post?.data.threadId).toBe(threadId);
    expect(post?.data.categoryId).toBe(categoryId);
    expect(typeof post?.id).toBe("number");
  });

  test("subscriber receives a new thread event with its opening post", async () => {
    const { tap } = await openStream(admin.cookie);
    await tap?.waitFor((f) => f.event === "connected");
    const createdId = await createThreadViaRpc("Stream thread", categoryId);
    const frames = await tap?.waitFor((f) => f.event === "forum.thread" && f.data.thread.id === createdId);
    const thread = frames?.find((f) => f.event === "forum.thread");
    expect(thread).toBeDefined();
    expect(thread?.data.thread.title).toBe("Stream thread");
    expect(thread?.data.post.body).toContain("Opening Stream thread");
  });

  test("thread filter hides posts from other threads", async () => {
    const { tap } = await openStream(admin.cookie, `?threadId=${otherThreadId}`);
    await tap?.waitFor((f) => f.event === "connected");
    await createPostViaRpc(threadId, "Post in the other thread");
    const quiet = await tap?.waitQuiet(600);
    expect(quiet?.filter((f) => f.event === "forum.post")).toHaveLength(0);
    const matching = await createPostViaRpc(otherThreadId, "Post in the watched thread");
    const frames = await tap?.waitFor((f) => f.event === "forum.post" && f.data.post.id === matching);
    expect(frames?.find((f) => f.event === "forum.post")?.data.post.id).toBe(matching);
  });

  test("category filter hides posts from other categories", async () => {
    const { tap } = await openStream(admin.cookie, `?categoryId=${otherCategoryId}`);
    await tap?.waitFor((f) => f.event === "connected");
    await createPostViaRpc(threadId, "Post in General");
    const quiet = await tap?.waitQuiet(600);
    expect(quiet?.filter((f) => f.event === "forum.post")).toHaveLength(0);
  });

  test("two subscribers both receive the same post", async () => {
    const first = await openStream(admin.cookie);
    const second = await openStream(admin.cookie);
    await first.tap?.waitFor((f) => f.event === "connected");
    await second.tap?.waitFor((f) => f.event === "connected");
    const postId = await createPostViaRpc(threadId, "Broadcast to two subscribers");
    const a = await first.tap?.waitFor((f) => f.event === "forum.post" && f.data.post.id === postId);
    const b = await second.tap?.waitFor((f) => f.event === "forum.post" && f.data.post.id === postId);
    expect(a?.find((f) => f.event === "forum.post")?.data.post.id).toBe(postId);
    expect(b?.find((f) => f.event === "forum.post")?.data.post.id).toBe(postId);
  });

  test("Last-Event-ID replays missed events on reconnect", async () => {
    const first = await openStream(admin.cookie);
    await first.tap?.waitFor((f) => f.event === "connected");
    const firstPostId = await createPostViaRpc(threadId, "First replay post");
    const seen = await first.tap?.waitFor((f) => f.event === "forum.post" && f.data.post.id === firstPostId);
    const firstEvent = seen?.find((f) => f.event === "forum.post");
    expect(firstEvent?.data.post.id).toBe(firstPostId);
    const lastId = firstEvent?.id as number;
    await first.tap?.cancel();
    taps = taps.filter((t) => t !== first.tap);
    const secondPostId = await createPostViaRpc(threadId, "Second replay post");
    const second = await openStream(admin.cookie, "", { "last-event-id": String(lastId) });
    const replayed = await second.tap?.waitFor(
      (f) => f.event === "forum.post" && f.data.post.id === secondPostId,
    );
    const posts = (replayed ?? []).filter((f) => f.event === "forum.post");
    expect(posts.map((p) => p.data.post.id)).toContain(secondPostId);
    expect(posts.map((p) => p.data.post.id)).not.toContain(firstPostId);
  });

  test("heartbeat frames reach subscribers and disconnect cleans up", async () => {
    const before = forumHub.subscriberCount;
    const { tap } = await openStream(admin.cookie);
    expect(forumHub.subscriberCount).toBe(before + 1);
    await tap?.waitFor((f) => f.event === "connected");
    forumHub.sendHeartbeat();
    const frames = await tap?.waitFor((f) => f.event === "heartbeat");
    expect(frames?.some((f) => f.event === "heartbeat")).toBe(true);
    await tap?.cancel();
    taps = taps.filter((t) => t !== tap);
    await sleep(100);
    expect(forumHub.subscriberCount).toBe(before);
  });
});

describe("forum hub core", () => {
  test("publish, filter, replay and unsubscribe work in isolation", () => {
    const hub = createForumHub();
    const received: ForumStreamEvent[] = [];
    const thread = {
      id: "t1",
      categoryId: "c1",
      categoryName: "General",
      title: "T",
      authorId: null,
      author: "",
      isPinned: false,
      isLocked: false,
      lastActivityAt: null,
      postCount: 1,
    };
    const post = {
      id: "p1",
      threadId: "t1",
      authorId: null,
      author: "",
      body: "hi",
      createdAt: null,
    };
    const other = { ...post, id: "p2", threadId: "t2" };
    const unsubscribe = hub.subscribe({
      id: "s1",
      threadId: "t1",
      categoryId: null,
      send: (event) => received.push(event),
    });
    const published = hub.publishThread(thread, post);
    expect(published.id).toBeGreaterThan(0);
    expect(received).toHaveLength(1);
    expect(received[0]?.type).toBe("forum.thread");
    hub.publishPost(other, "c1");
    expect(received).toHaveLength(1);
    const replayed = hub.replaySince(0, { threadId: "t1", categoryId: null });
    expect(replayed.map((e) => e.id)).toContain(published.id);
    expect(hub.replaySince(published.id, { threadId: "t1", categoryId: null })).toHaveLength(0);
    unsubscribe();
    unsubscribe();
    hub.publishPost({ ...post, id: "p3" }, "c1");
    expect(received).toHaveLength(1);
    expect(hub.subscriberCount).toBe(0);
  });

  test("heartbeat does not advance the event sequence", () => {
    const hub = createForumHub();
    let heartbeats = 0;
    hub.subscribe({
      id: "s1",
      threadId: null,
      categoryId: null,
      send: (event) => {
        if (event.type === "heartbeat") {
          heartbeats += 1;
        }
      },
    });
    const before = hub.lastEventId;
    hub.sendHeartbeat();
    expect(heartbeats).toBe(1);
    expect(hub.lastEventId).toBe(before);
    expect(
      encodeForumEvent({ id: 1, type: "heartbeat", threadId: null, categoryId: null, data: {} }),
    ).not.toContain("id: ");
    expect(
      encodeForumEvent({
        id: 7,
        type: "forum.post",
        threadId: "t",
        categoryId: "c",
        data: { type: "forum.post" },
      }),
    ).toBe('id: 7\nevent: forum.post\ndata: {"type":"forum.post"}\n\n');
  });
});

describe("forum stream client", () => {
  test("subscribeForumStream wires events and closes on unsubscribe", () => {
    const listeners = new Map<string, ((event: unknown) => void)[]>();
    let closed = false;
    let seenUrl = "";
    class FakeEventSource {
      constructor(url: string, _opts?: { withCredentials?: boolean }) {
        seenUrl = url;
      }
      addEventListener(type: string, fn: (event: unknown) => void): void {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      }
      close(): void {
        closed = true;
      }
    }
    const posts: Loose[] = [];
    const threads: Loose[] = [];
    const unsubscribe = subscribeForumStream({
      threadId: "t1",
      onPost: (e) => posts.push(e),
      onThread: (e) => threads.push(e),
      eventSourceImpl: FakeEventSource as unknown as typeof EventSource,
    });
    expect(seenUrl).toBe("/api/forum/stream?threadId=t1");
    for (const fn of listeners.get("forum.post") ?? []) {
      fn({ data: JSON.stringify({ type: "forum.post", post: { id: "p9" } }) });
    }
    for (const fn of listeners.get("forum.thread") ?? []) {
      fn({ data: JSON.stringify({ type: "forum.thread", thread: { id: "t9" } }) });
    }
    expect(posts[0]?.post.id).toBe("p9");
    expect(threads[0]?.thread.id).toBe("t9");
    unsubscribe();
    expect(closed).toBe(true);
  });
});
