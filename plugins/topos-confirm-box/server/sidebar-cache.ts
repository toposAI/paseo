/**
 * サイドバー走査(readSidebarNotesAsync)の結果の控え(ui-6088ca99b7)。
 * - 画面からの操作(move/save/open)の後は `invalidate` で捨て、古い一覧は出さない。
 * - 通常の取得は前回をすぐ返し、裏で1回だけ読み直す(serveStale)。
 * - 初回だけ待つ。読み直しが返らなければ、古い一覧に理由を添えて返す。
 * - 1回の読み直しには上限(LOAD_TIMEOUT_MS)があり、超えたら失敗として扱う。
 *   ただし元の読みは裏に残り続けうるため、終わっていない読みが2本ある間は新しい読みを始めない。
 */
import type { SidebarNotesResult } from "./notes.js";

/** 前回結果をそのまま返す期間。 */
export const SIDEBAR_TTL_MS = 10_000;
/** 前回結果の古さの上限。これを超えたら待って読み直し、返らなければ理由を添えて返す。 */
export const SIDEBAR_STALE_MS = 120_000;
/** 超えたとき裏で読み直しを待つ最大時間(前回一覧は1秒以内に返す)。 */
export const SIDEBAR_WAIT_MS = 800;
/** 1回の読み直しの上限。超えたら失敗として扱う(元の読みは裏に残る)。 */
export const SIDEBAR_LOAD_TIMEOUT_MS = 15_000;
/** 終わっていない読みがこの数を超えたら、新しい読みを始めない。 */
export const SIDEBAR_MAX_PENDING_LOADS = 2;

export interface SidebarCacheOptions {
  /** 実際の読み込み(テストでは差し替え可能)。 */
  load: () => Promise<SidebarNotesResult>;
  /** 時刻の取得(テスト用。無ければ Date.now)。 */
  now?: () => number;
  ttlMs?: number;
  staleMs?: number;
  waitMs?: number;
  loadTimeoutMs?: number;
  maxPendingLoads?: number;
}

export interface SidebarCache {
  /** 前回結果があればそれを返し、無ければ読み直して返す。 */
  get(): Promise<SidebarNotesResult>;
  /** 操作の直後に呼ぶ。古い結果と飛行中の読みの扱いを捨てる(飛行中だった読みは控えに入らない)。 */
  invalidate(): void;
  /** 控えの作った時刻(無ければ null)。応答の generatedAt 用。 */
  lastAt(): number | null;
}

export function createSidebarCache(opts: SidebarCacheOptions): SidebarCache {
  const now = opts.now ?? (() => Date.now());
  const ttlMs = opts.ttlMs ?? SIDEBAR_TTL_MS;
  const staleMs = opts.staleMs ?? SIDEBAR_STALE_MS;
  const waitMs = opts.waitMs ?? SIDEBAR_WAIT_MS;
  const loadTimeoutMs = opts.loadTimeoutMs ?? SIDEBAR_LOAD_TIMEOUT_MS;
  const maxPending = opts.maxPendingLoads ?? SIDEBAR_MAX_PENDING_LOADS;

  let last: { at: number; value: SidebarNotesResult } | null = null;
  let lastError: string | null = null;
  let generation = 0;
  /** 控え待ちとして見なす飛行中の読み(上限付きのPromise)。 */
  let inflight: Promise<SidebarNotesResult> | null = null;
  /** 上限を超えても裏に残っている本来の読みの数(新しい読みを始めるかどうかの判定に使う)。 */
  let pendingLoads = 0;

  const errorMessage = (prefix: string, e: unknown): string =>
    `${prefix}: ${(e as Error).message}`.slice(0, 200);

  /**
   * 本来の読みを走らせる。1回だけ上限を付け、超えたら失敗として扱う。
   * 上限で捨てられても本来の読みは裏で続くため、`pendingLoads` で数え、
   * 終わるまで新しい読みを始めない(返らない読みの重なりを抑える)。
   */
  function startLoad(gen: number): Promise<SidebarNotesResult> {
    pendingLoads += 1;
    const raw = opts.load();
    const clearPending = (): void => {
      pendingLoads = Math.max(0, pendingLoads - 1);
    };
    raw.then(clearPending, clearPending);
    const timed = new Promise<SidebarNotesResult>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              `ノートの読み直しが${Math.round(loadTimeoutMs / 1000)}秒で返りません(時間切れ)`,
            ),
          ),
        loadTimeoutMs,
      );
      raw.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
          return undefined;
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
          return undefined;
        },
      );
    });
    const p = timed.then(
      (v) => {
        if (inflight === p) inflight = null;
        if (gen === generation) {
          last = { at: now(), value: v };
          lastError = null;
        }
        return v;
      },
      (e) => {
        if (inflight === p) inflight = null;
        if (gen === generation) {
          lastError = errorMessage("ノートを読めません", e);
        }
        throw e;
      },
    );
    inflight = p;
    return p;
  }

  const canStartLoad = (): boolean => pendingLoads < maxPending;

  async function get(): Promise<SidebarNotesResult> {
    const gen = generation;
    const prev = last;
    if (prev) {
      const age = now() - prev.at;
      if (age < ttlMs) return prev.value;
      if (inflight === null && canStartLoad()) {
        inflight = startLoad(gen);
        inflight.catch(() => undefined);
      }
      if (age > staleMs) {
        if (inflight === null) {
          // 終わっていない読みが上限に達している: 新しい読みは始めず、理由を添えて返す
          const why = lastError ?? "ノートの読み直しが返りません(古い一覧を返しています)";
          return { ...prev.value, error: why };
        }
        const waited = await Promise.race([
          inflight.then(
            () => true,
            () => false,
          ),
          new Promise<boolean>((r) => setTimeout(() => r(false), waitMs)),
        ]);
        if (waited && last && generation === gen) return last.value;
        const why = lastError ?? "ノートの読み直しが返りません(古い一覧を返しています)";
        return { ...prev.value, error: why };
      }
      return lastError ? { ...prev.value, error: lastError } : prev.value;
    }
    if (inflight !== null) return inflight;
    if (!canStartLoad()) {
      throw new Error("ノートを読めません: 前回の読み直しが返りません(古い一覧もありません)");
    }
    return startLoad(gen);
  }

  return {
    get,
    invalidate(): void {
      generation += 1;
      last = null;
      lastError = null;
      inflight = null;
    },
    lastAt(): number | null {
      return last?.at ?? null;
    },
  };
}
