/**
 * In-process publish/subscribe hub for live forum notifications (SKILL §7).
 *
 * The hub is transport-agnostic: RPC handlers publish forum thread/post events
 * into it, and the SSE handler in `./stream` subscribes one connection per
 * subscriber. Events carry a monotonic sequence id so a reconnecting client
 * can replay what it missed with `Last-Event-ID`; only the last
 * {@link FORUM_EVENT_BUFFER_SIZE} events are kept, so replay is bounded and
 * a slow or dead subscriber can never grow memory without limit.
 *
 * Security invariants: the hub itself performs no authorization — the SSE
 * handler only subscribes callers who already passed the `forum:read` grant
 * check (internal `users` only; members never receive grants, so they never
 * reach the hub). Subscribers may additionally filter by one thread or one
 * category; filtering is a preference, not an authorization boundary, because
 * every subscriber is already allowed to read every forum category.
 */
import type { ForumPost, ForumThread } from "../content/forum";

/** SSE event types emitted on the forum stream. */
export type ForumStreamEventType = "connected" | "forum.thread" | "forum.post" | "heartbeat";

/** How many recent events are kept for `Last-Event-ID` replay. */
export const FORUM_EVENT_BUFFER_SIZE = 100;
/** Milliseconds between heartbeat frames on an open stream. */
export const FORUM_HEARTBEAT_MS = 25_000;

/** One event on the forum stream. */
export interface ForumStreamEvent {
  /** Monotonic sequence id; `0` for the `connected` frame, which is not replayable. */
  id: number;
  /** SSE event name. */
  type: ForumStreamEventType;
  /** Thread the event belongs to, or `null` for stream-level frames. */
  threadId: string | null;
  /** Category the event belongs to, or `null` for stream-level frames. */
  categoryId: string | null;
  /** JSON-serializable event payload. */
  data: Record<string, unknown>;
}

/** A connected SSE subscriber. */
export interface ForumSubscriber {
  /** Unique subscriber id (UUIDv7). */
  id: string;
  /** Only events from this thread, or `null` for all threads. */
  threadId: string | null;
  /** Only events from this category, or `null` for all categories. */
  categoryId: string | null;
  /**
   * Deliver one event to the subscriber.
   * @throws when the underlying stream is closed; the hub unsubscribes on throw.
   */
  send(event: ForumStreamEvent): void;
}

/** Subscription filter: one thread, one category, or the whole forum. */
export interface ForumSubscriptionFilter {
  /** Only events from this thread. */
  threadId?: string | null | undefined;
  /** Only events from this category. */
  categoryId?: string | null | undefined;
}

/**
 * Encodes one event as an SSE frame.
 * @param event - event to encode; heartbeat frames carry no `id` so they never
 *   advance a client's `Last-Event-ID` cursor.
 * @returns the frame bytes (without a trailing byte-order mark).
 */
export function encodeForumEvent(event: ForumStreamEvent): string {
  const id = event.type === "heartbeat" ? "" : `id: ${event.id}\n`;
  return `${id}event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

/**
 * In-process forum event hub.
 */
export class ForumHub {
  private subscribers = new Map<string, ForumSubscriber>();
  private buffer: ForumStreamEvent[] = [];
  private nextId = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  /** Number of currently connected subscribers. */
  get subscriberCount(): number {
    return this.subscribers.size;
  }

  /** Sequence id of the most recently published event (`0` when none). */
  get lastEventId(): number {
    return this.nextId;
  }

  /**
   * Subscribes a client. Starts the shared heartbeat timer on the first
   * subscriber and stops it when the last one leaves.
   * @param subscriber - subscriber with its filter and `send` callback.
   * @returns an unsubscribe function; safe to call more than once.
   */
  subscribe(subscriber: ForumSubscriber): () => void {
    this.subscribers.set(subscriber.id, subscriber);
    if (this.subscribers.size === 1) {
      this.startHeartbeat();
    }
    let done = false;
    return () => {
      if (done) {
        return;
      }
      done = true;
      this.subscribers.delete(subscriber.id);
      if (this.subscribers.size === 0) {
        this.stopHeartbeat();
      }
    };
  }

  /**
   * Publishes a new thread (with its opening post) to matching subscribers.
   * @param thread - created thread.
   * @param post - its opening post.
   * @returns the published event.
   */
  publishThread(thread: ForumThread, post: ForumPost): ForumStreamEvent {
    return this.publish({
      type: "forum.thread",
      threadId: thread.id,
      categoryId: thread.categoryId,
      data: {
        type: "forum.thread",
        threadId: thread.id,
        categoryId: thread.categoryId,
        thread: { ...thread },
        post: { ...post },
      },
    });
  }

  /**
   * Publishes a new reply to matching subscribers.
   * @param post - created post.
   * @param categoryId - category of the post's thread.
   * @returns the published event.
   */
  publishPost(post: ForumPost, categoryId: string): ForumStreamEvent {
    return this.publish({
      type: "forum.post",
      threadId: post.threadId,
      categoryId,
      data: {
        type: "forum.post",
        threadId: post.threadId,
        categoryId,
        post: { ...post },
      },
    });
  }

  /**
   * Sends a heartbeat frame to every subscriber. Heartbeats are not buffered
   * and do not advance the event sequence.
   */
  sendHeartbeat(): void {
    const frame: ForumStreamEvent = {
      id: this.nextId,
      type: "heartbeat",
      threadId: null,
      categoryId: null,
      data: { type: "heartbeat", at: new Date().toISOString() },
    };
    for (const subscriber of [...this.subscribers.values()]) {
      try {
        subscriber.send(frame);
      } catch {
        this.subscribers.delete(subscriber.id);
      }
    }
    if (this.subscribers.size === 0) {
      this.stopHeartbeat();
    }
  }

  /**
   * Returns buffered events after a sequence id that match a filter, for
   * `Last-Event-ID` replay on reconnect. Events at or before the buffer's
   * oldest id are gone; the caller then replays everything still buffered.
   * @param lastId - last event id the client received (`0` replays everything buffered).
   * @param filter - thread/category filter of the reconnecting subscriber.
   * @returns matching buffered events in publication order.
   */
  replaySince(lastId: number, filter: ForumSubscriptionFilter): ForumStreamEvent[] {
    return this.buffer.filter((event) => event.id > lastId && this.matches(event, filter));
  }

  private publish(event: Omit<ForumStreamEvent, "id">): ForumStreamEvent {
    const full: ForumStreamEvent = { ...event, id: ++this.nextId };
    this.buffer.push(full);
    if (this.buffer.length > FORUM_EVENT_BUFFER_SIZE) {
      this.buffer.shift();
    }
    for (const subscriber of [...this.subscribers.values()]) {
      if (!this.matches(full, subscriber)) {
        continue;
      }
      try {
        subscriber.send(full);
      } catch {
        this.subscribers.delete(subscriber.id);
      }
    }
    if (this.subscribers.size === 0) {
      this.stopHeartbeat();
    }
    return full;
  }

  private matches(event: ForumStreamEvent, filter: ForumSubscriptionFilter): boolean {
    const threadId = filter.threadId ?? null;
    const categoryId = filter.categoryId ?? null;
    if (threadId !== null && event.threadId !== threadId) {
      return false;
    }
    if (threadId === null && categoryId !== null && event.categoryId !== categoryId) {
      return false;
    }
    return true;
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      return;
    }
    this.heartbeatTimer = setInterval(() => this.sendHeartbeat(), FORUM_HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer === null) {
      return;
    }
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }
}

/** Process-wide hub shared by the RPC publishers and the SSE handler. */
export const forumHub = new ForumHub();

/**
 * Creates an isolated hub (for tests).
 * @returns a fresh hub with no subscribers and an empty replay buffer.
 */
export function createForumHub(): ForumHub {
  return new ForumHub();
}

/**
 * Publishes a new thread to the process-wide hub.
 * @param thread - created thread.
 * @param post - its opening post.
 * @returns the published event.
 */
export function publishForumThread(thread: ForumThread, post: ForumPost): ForumStreamEvent {
  return forumHub.publishThread(thread, post);
}

/**
 * Publishes a new reply to the process-wide hub.
 * @param post - created post.
 * @param categoryId - category of the post's thread.
 * @returns the published event.
 */
export function publishForumPost(post: ForumPost, categoryId: string): ForumStreamEvent {
  return forumHub.publishPost(post, categoryId);
}
