import { statSync } from "node:fs";

/**
 * Shares one native directory watch between users of the same path string within
 * one instance and, on macOS, keeps it open for a while after the last one leaves.
 *
 * On macOS libuv folds every directory `fs.watch` of the process into a single
 * FSEventStream and rebuilds it (a new fseventsd client) each time a handle is
 * added or closed. Close-and-reopen churn is therefore what has to be avoided.
 */

export const WATCH_LINGER_MS = process.platform === "darwin" ? 60_000 : 0;

export type WatchListener = (eventType: string, filename: string | null) => void;

export interface DirectoryWatchHandle {
  close(): void;
  on(event: "error", listener: (error: Error) => void): unknown;
  ref?(): unknown;
  unref?(): unknown;
}

export type OpenDirectoryWatch = (path: string, listener: WatchListener) => DirectoryWatchHandle;

export interface SharedDirectoryWatches {
  watch: OpenDirectoryWatch;
  /** Closes watches nobody uses now, and stops lingering from then on. */
  dispose(): void;
}

interface Subscriber {
  listener: WatchListener;
  onError: Array<(error: Error) => void>;
}

interface SharedWatch {
  identity: string | null;
  native: DirectoryWatchHandle | null;
  subscribers: Set<Subscriber>;
  lingerTimer: NodeJS.Timeout | null;
}

export function createSharedDirectoryWatches(
  open: OpenDirectoryWatch,
  lingerMs: number = WATCH_LINGER_MS,
): SharedDirectoryWatches {
  const watches = new Map<string, SharedWatch>();
  let disposed = false;

  function discard(path: string, shared: SharedWatch): void {
    if (watches.get(path) === shared) watches.delete(path);
    if (shared.lingerTimer) clearTimeout(shared.lingerTimer);
    shared.lingerTimer = null;
    shared.native?.close();
    shared.native = null;
  }

  function start(path: string): SharedWatch {
    const shared: SharedWatch = {
      identity: identify(path),
      native: null,
      subscribers: new Set(),
      lingerTimer: null,
    };
    shared.native = open(path, (eventType, filename) => {
      // Snapshot: a listener may resubscribe while the event is being delivered.
      Array.from(shared.subscribers).forEach((subscriber) =>
        subscriber.listener(eventType, filename),
      );
    });
    shared.native.on("error", (error) => {
      const subscribers = [...shared.subscribers];
      discard(path, shared);
      for (const subscriber of subscribers) {
        for (const onError of subscriber.onError) onError(error);
      }
    });
    watches.set(path, shared);
    return shared;
  }

  function acquire(path: string): SharedWatch {
    const existing = watches.get(path);
    if (!existing) return start(path);
    // A directory deleted and recreated at the same path needs a fresh watch.
    // Current users of the old one keep it until they leave.
    if (existing.identity === null || existing.identity !== identify(path)) {
      watches.delete(path);
      if (existing.subscribers.size === 0) discard(path, existing);
      return start(path);
    }
    if (existing.lingerTimer) clearTimeout(existing.lingerTimer);
    existing.lingerTimer = null;
    existing.native?.ref?.();
    return existing;
  }

  function release(path: string, shared: SharedWatch): void {
    if (shared.subscribers.size > 0 || !shared.native) return;
    if (disposed || lingerMs <= 0 || watches.get(path) !== shared) {
      discard(path, shared);
      return;
    }
    shared.lingerTimer = setTimeout(() => discard(path, shared), lingerMs);
    shared.lingerTimer.unref?.();
    // An idle watch must not hold the process open either.
    shared.native.unref?.();
  }

  return {
    watch(path, listener) {
      const shared = acquire(path);
      const subscriber: Subscriber = { listener, onError: [] };
      shared.subscribers.add(subscriber);
      return {
        close: () => {
          if (shared.subscribers.delete(subscriber)) release(path, shared);
        },
        on: (_event, onError) => subscriber.onError.push(onError),
      };
    },
    dispose() {
      disposed = true;
      for (const [path, shared] of watches) {
        if (shared.subscribers.size === 0) discard(path, shared);
      }
    },
  };
}

function identify(path: string): string | null {
  try {
    const stats = statSync(path);
    // Birth time tells apart a recreated directory that got the same inode.
    return `${stats.dev}:${stats.ino}:${stats.birthtimeMs}`;
  } catch {
    return null;
  }
}
