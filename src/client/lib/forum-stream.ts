/**
 * Live forum notifications client (`GET /api/forum/stream`, SKILL §7).
 *
 * Opens one `EventSource` per subscription; the browser reconnects
 * automatically and replays missed events via `Last-Event-ID`, so callers
 * only handle the three forum event types. The session cookie is sent
 * automatically (same-origin); no CSRF header is needed or possible for
 * `EventSource`. Forum reading is internal `users`-only — a `members`
 * session gets `403` from the server and surfaces here as `onError`.
 */

/** A forum post as delivered on the stream. */
export interface ForumStreamPost {
  id: string;
  threadId: string;
  authorId: string | null;
  author: string;
  body: string;
  createdAt: string | null;
}

/** A forum thread as delivered on a `forum.thread` event. */
export interface ForumStreamThread {
  id: string;
  categoryId: string;
  categoryName: string;
  title: string;
  authorId: string | null;
  author: string;
  isPinned: boolean;
  isLocked: boolean;
  lastActivityAt: string | null;
  postCount: number;
}

/** Payload of a `forum.post` event. */
export interface ForumPostEvent {
  type: "forum.post";
  threadId: string;
  categoryId: string;
  post: ForumStreamPost;
}

/** Payload of a `forum.thread` event (thread + its opening post). */
export interface ForumThreadEvent {
  type: "forum.thread";
  threadId: string;
  categoryId: string;
  thread: ForumStreamThread;
  post: ForumStreamPost;
}

/** Options for {@link subscribeForumStream}. */
export interface ForumStreamOptions {
  /** Only events from this thread. */
  threadId?: string | undefined;
  /** Only events from this category. */
  categoryId?: string | undefined;
  /** Called for every new reply. */
  onPost: (event: ForumPostEvent) => void;
  /** Called for every new thread. */
  onThread: (event: ForumThreadEvent) => void;
  /** Called on the `connected` frame and on every heartbeat. */
  onHeartbeat?: ((at: string) => void) | undefined;
  /** Called when the stream errors (e.g. `401`/`403`, network loss). */
  onError?: ((error: Event) => void) | undefined;
  /** `EventSource` factory; injectable for tests. Defaults to the global. */
  eventSourceImpl?: typeof EventSource | undefined;
}

/**
 * Subscribes to live forum notifications.
 * @param options - filters, callbacks and an optional `EventSource` factory.
 * @returns an unsubscribe function that closes the stream.
 */
export function subscribeForumStream(options: ForumStreamOptions): () => void {
  const query = new URLSearchParams();
  if (options.threadId !== undefined) {
    query.set("threadId", options.threadId);
  }
  if (options.categoryId !== undefined) {
    query.set("categoryId", options.categoryId);
  }
  const suffix = query.size === 0 ? "" : `?${query.toString()}`;
  const Source = options.eventSourceImpl ?? EventSource;
  const source = new Source(`/api/forum/stream${suffix}`, { withCredentials: true });
  const parse = (raw: string): Record<string, unknown> => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  };
  source.addEventListener("forum.post", (e) => {
    options.onPost(parse((e as MessageEvent).data) as unknown as ForumPostEvent);
  });
  source.addEventListener("forum.thread", (e) => {
    options.onThread(parse((e as MessageEvent).data) as unknown as ForumThreadEvent);
  });
  source.addEventListener("heartbeat", (e) => {
    const at = parse((e as MessageEvent).data).at;
    options.onHeartbeat?.(typeof at === "string" ? at : "");
  });
  source.addEventListener("error", (e) => {
    options.onError?.(e);
  });
  return () => source.close();
}
