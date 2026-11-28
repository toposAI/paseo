/**
 * 時間でなく**中身の変化**で切る控え。確認箱の件数・指示の一覧・一覧の組み立てが共通で使う。
 *
 * - 読む元のファイルの更新時刻と大きさ(=指紋)が前回と同じなら、組み直さない。
 * - 指紋が変わったとき: 前回の値をすぐ返し、裏で取り直す(`serveStale`)。値が無い初回だけ待つ。
 * - この画面からの書き込みの後(`invalidate`)は前回の値を**使わず**、新しい結果を待つ。
 *   書き込み前に走り出していた計算の結果は、世代が違うので控えに入れない。
 * - 経過時間だけで変わる欄(期限・「何分前」)のために、指紋が同じでも `maxAgeMs` を超えたら取り直す。
 */
import fs from "node:fs";
import path from "node:path";

export interface StampSource {
  /** ファイル、または `match` を付けたディレクトリ(直下のファイルだけ)。 */
  path: string;
  /** ディレクトリの中で指紋に入れる名前。無ければ path 自体の stat だけ。 */
  match?: (name: string) => boolean;
}

async function statPart(full: string): Promise<string> {
  try {
    const st = await fs.promises.stat(full);
    return `${full}:${st.size}:${st.mtimeMs}`;
  } catch {
    return `${full}:-`;
  }
}

/** 指紋を作る(非同期。本体の他の応答を止めない)。例外は投げない。 */
export async function fileStamp(sources: StampSource[]): Promise<string> {
  const parts = await Promise.all(
    sources.map(async (s) => {
      if (!s.match) return statPart(s.path);
      let names: string[];
      try {
        names = await fs.promises.readdir(s.path);
      } catch {
        return `${s.path}:-`;
      }
      const files = names.filter(s.match).sort();
      const stats = await Promise.all(files.map((n) => statPart(path.join(s.path, n))));
      return `${s.path}[${stats.join(",")}]`;
    }),
  );
  return parts.join("|");
}

export interface CacheEntry<T> {
  stamp: string;
  at: number;
  value: T;
}

export interface StampedCacheOptions<T> {
  stamp: (key: string) => Promise<string>;
  run: (key: string) => Promise<T>;
  /** 指紋が同じでもこれを超えたら取り直す。 */
  maxAgeMs: number;
  /** 裏の取り直しが失敗し続けたとき、古い値を返し続ける上限。超えたら待って失敗を見せる。 */
  maxStaleMs?: number;
  /** 指紋が変わったときに前回の値をすぐ返すか(偽なら新しい結果を待つ)。 */
  serveStale: boolean;
  /** 偽を返した値は控えに入れない(「数えられない」を固定しない)。 */
  cacheable?: (value: T) => boolean;
  /**
   * 控えが無いときに `cacheable` が偽の値が出たら、この時間だけは返し続ける(その後は裏で取り直す)。
   * 計算が打ち切られ続ける間、毎回待たせないため。ファイルの控えには書かない。
   */
  retryMs?: number;
  /** 再起動をまたぐ控え(任意)。 */
  load?: (key: string) => CacheEntry<T> | null;
  save?: (key: string, entry: CacheEntry<T>) => void;
  now?: () => number;
}

export interface StampedCache<T> {
  get(key?: string): Promise<T>;
  invalidate(): void;
}

export function stampedCache<T>(o: StampedCacheOptions<T>): StampedCache<T> {
  const now = o.now ?? Date.now;
  const maxStaleMs = o.maxStaleMs ?? 10 * 60_000;
  let generation = 0;
  const entries = new Map<string, CacheEntry<T> & { generation: number }>();
  const inflight = new Map<string, { generation: number; promise: Promise<T> }>();
  const failingSince = new Map<string, number>();

  const refresh = (key: string, stamp: string): Promise<T> => {
    const running = inflight.get(key);
    if (running && running.generation === generation) return running.promise;
    const mine = generation;
    // 指紋は計算を始める前の物を覚える(計算中の変化は次の呼び出しで違いになる)
    const promise = o
      .run(key)
      .then((value) => {
        failingSince.delete(key);
        if (mine === generation && (o.cacheable?.(value) ?? true)) {
          const entry = { stamp, at: now(), value };
          entries.set(key, { ...entry, generation: mine });
          o.save?.(key, entry);
        } else if (
          mine === generation &&
          o.retryMs !== undefined &&
          entries.get(key)?.generation !== mine
        ) {
          const at = now() - o.maxAgeMs + o.retryMs;
          entries.set(key, { stamp, at, value, generation: mine });
        }
        return value;
      })
      .catch((error: unknown) => {
        if (!failingSince.has(key)) failingSince.set(key, now());
        throw error;
      })
      .finally(() => {
        if (inflight.get(key)?.promise === promise) inflight.delete(key);
      });
    inflight.set(key, { generation: mine, promise });
    return promise;
  };

  return {
    async get(key = "") {
      const stamp = await o.stamp(key);
      let hit = entries.get(key);
      // 再起動後の1回目だけファイルの控えを使う(書き込みの後は使わない)
      if (!hit && generation === 0 && o.load) {
        const saved = o.load(key);
        if (saved) {
          hit = { ...saved, generation };
          entries.set(key, hit);
        }
      }
      if (!hit || hit.generation !== generation) return refresh(key, stamp);
      const age = now() - hit.at;
      if (hit.stamp === stamp && age < o.maxAgeMs) return hit.value;
      // 古くても先に出す(画面に「何秒前の内容か」が出る)。取り直しが失敗し続けたら待って失敗を見せる
      const failed = failingSince.get(key);
      if (o.serveStale && (failed === undefined || now() - failed < maxStaleMs)) {
        refresh(key, stamp).catch(() => {});
        return hit.value;
      }
      return refresh(key, stamp);
    },
    invalidate() {
      generation += 1;
      // ファイルの控えから書き込み前の値を戻さないよう、世代 0 には戻らない
    },
  };
}
