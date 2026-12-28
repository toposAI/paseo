/**
 * 確認箱カードのチャット宛先(=この欄に答えるスレ)を決める純関数。
 *
 * 2026-10-25 ユーザー決定: 宛先は「投函元の**上のスレ**」(登録簿 `child_threads.json` の
 * `parent_agent_id`)。上が無ければ投函元本人。上が閉じていれば領域司令塔(F-80/topos開発/Paseo UI)、
 * それも無ければ総司令塔。登録簿に無い投函元は「未登録」と明示し、ノートの題名・key から領域を推定して
 * 領域司令塔へ送る(推定できなければ総司令塔)。
 *
 * 上のスレが司令塔とは限らない(だから「司令塔を探す」のでなく「登録簿の親を引く」)。
 * 直接の親だけを引き、祖父母には上がらない(親が閉じた時の次点は領域司令塔→総司令塔)。
 */

export interface RegistryEntry {
  agentId: string;
  title: string;
  parentAgentId: string | null;
  parentTitle: string | null;
  /** 登録簿で `archived: true`(閉じて宛先にできない)。 */
  archived: boolean;
  /** 登録簿の状態(`待機`/`完了` など)。題名で司令塔を引くとき、旧スレ(完了)を外すのに使う。 */
  status?: string;
  /** 登録簿の更新時刻(ms)。同名が複数あるときの新しい方の判定に使う。 */
  updatedAt?: number;
}

/** 起こしデーモンの領域名 → 司令塔の agent id(`domains/<領域>/coordinator_id`)。 */
export type DomainCoordinators = Readonly<Record<string, string>>;

export interface RoutingContext {
  registry: readonly RegistryEntry[];
  domainCoordinators: DomainCoordinators;
}

export const EMPTY_ROUTING: RoutingContext = { registry: [], domainCoordinators: {} };

export type DestinationReason = "parent" | "self" | "domain" | "general" | "unresolved";

export interface CardDestination {
  /** チャットを送る agent id。誰も決められなければ null(UI が従来どおり総司令塔へ振り替える)。 */
  id: string | null;
  /** 「この欄に答えるスレ」として画面に出す文字列(短ID+題名、未登録なら明示)。 */
  label: string;
  reason: DestinationReason;
  /** 投函元が登録簿に載っていたか。 */
  registered: boolean;
}

export const DOMAIN_LABEL: Readonly<Record<string, string>> = {
  f80: "F-80司令塔",
  topos_dev: "topos開発",
  paseo_ui: "Paseo UI",
  general: "総司令塔",
};

/** 登録簿に無い投函元の領域推定(ノートの id・題名・legacy key に含まれる語)。判定できなければ null。 */
const DOMAIN_HINTS: readonly (readonly [string, RegExp])[] = [
  ["f80", /f-?80/i],
  ["topos_dev", /topos[-_ ]?dev|topos|家族版|家族報告|家族から/i],
  ["paseo_ui", /paseo|確認箱|サイドバー/i],
];

export function inferDomain(hint: string): string | null {
  for (const [domain, re] of DOMAIN_HINTS) if (re.test(hint)) return domain;
  return null;
}

/**
 * Topos製品(家族報告・家族版/個人版Topos)のカードか。
 * 2026-11-06 ユーザー再指摘「Toposに関することは確認箱から総司令塔じゃなくて、Topos司令塔と
 * 話せるようにして」。投函元が登録簿に無い家族報告のカードは、これまで宛先なし=総司令塔へ
 * 振り替えられていた。題名・key がTopos製品を指すときだけ、登録簿の題名からTopos司令塔を引く。
 */
const TOPOS_HINT_RE = /(?<![A-Za-z])(?:topos(?![\s_-]?ai)|家族版|家族報告|家族から)/i;
const TOPOS_COMMANDER_TITLE = "Topos司令塔";

export function isToposHint(hint: string): boolean {
  return TOPOS_HINT_RE.test(hint);
}

/**
 * 登録簿から題名一致の**生きている**司令塔を引く(ハードコードしない=交代しても追随する)。
 * `archived` と状態「完了」の行は使わない。同名が複数なら更新時刻が新しい方。
 */
function commanderByTitle(registry: readonly RegistryEntry[], title: string): string | null {
  let best: RegistryEntry | null = null;
  for (const r of registry) {
    if (r.title.trim() !== title) continue;
    if (r.archived) continue;
    if (["完了", "done", "closed"].includes((r.status ?? "").trim())) continue;
    if (!best || (r.updatedAt ?? 0) >= (best.updatedAt ?? 0)) best = r;
  }
  return best?.agentId ?? null;
}

const commanderCache = new WeakMap<
  readonly RegistryEntry[],
  Map<string, string | null>
>();

/** 題名から司令塔を引く結果の控え(登録簿配列が同じ間は使い回す)。 */
function commanderByTitleCached(
  registry: readonly RegistryEntry[],
  title: string,
): string | null {
  let byTitle = commanderCache.get(registry);
  if (!byTitle) {
    byTitle = new Map();
    commanderCache.set(registry, byTitle);
  }
  if (byTitle.has(title)) return byTitle.get(title) ?? null;
  const found = commanderByTitle(registry, title);
  byTitle.set(title, found);
  return found;
}

function matchId(candidate: string, id: string): boolean {
  return candidate === id || (candidate.length >= 6 && id.startsWith(candidate));
}

/**
 * 登録簿の索引(正確一致と短IDの前方一致用)。台帳は1回だけ作り、名前解決のたびに
 * 全行をなめるのをやめる(項目ごとの宛先解決 × 登録簿1,600件超でイベントループを塞いでいた)。
 * 索引は登録簿配列そのものを鍵にする: 配列が同じなら同じ索引を使い回す。
 */
interface RegistryIndex {
  exact: Map<string, RegistryEntry>;
  /** 「6文字接頭辞 → その接頭辞で始まる行の並び(登録簿の順)」。
   *  `matchId` の前方一致は「候補がその行の agentId の接頭辞」なので、6文字で桶分けすれば
   *  候補は桶の中だけを見ればよい(桶の大きさは実質数件)。 */
  bySix: Map<string, RegistryEntry[]>;
}

const registryIndexCache = new WeakMap<readonly RegistryEntry[], RegistryIndex>();

function registryIndex(registry: readonly RegistryEntry[]): RegistryIndex {
  const cached = registryIndexCache.get(registry);
  if (cached) return cached;
  const exact = new Map<string, RegistryEntry>();
  const bySix = new Map<string, RegistryEntry[]>();
  for (const r of registry) {
    if (!exact.has(r.agentId)) exact.set(r.agentId, r);
    if (r.agentId.length >= 6) {
      const key = r.agentId.slice(0, 6);
      const bucket = bySix.get(key);
      if (bucket) bucket.push(r);
      else bySix.set(key, [r]);
    }
  }
  const index: RegistryIndex = { exact, bySix };
  registryIndexCache.set(registry, index);
  return index;
}

function findRegistryIndexed(
  registry: readonly RegistryEntry[],
  thread: string,
): RegistryEntry | null {
  if (!thread) return null;
  // 6文字未満の候補は `matchId` では正確一致だけが当たる(前方一致は6文字以上)。
  if (thread.length < 6) return registryIndex(registry).exact.get(thread) ?? null;
  const idx = registryIndex(registry);
  const exact = idx.exact.get(thread);
  if (exact) return exact;
  // 前方一致: 桶(先頭6文字)の中だけを登録簿順になめる(通常は数件)。
  const bucket = idx.bySix.get(thread.slice(0, 6));
  if (!bucket) return null;
  return bucket.find((r) => matchId(thread, r.agentId)) ?? null;
}

function domainOfCoordinator(domains: DomainCoordinators, id: string): string | null {
  return Object.keys(domains).find((d) => domains[d] === id) ?? null;
}

function labelFor(id: string, title: string | null, domains: DomainCoordinators): string {
  const domain = domainOfCoordinator(domains, id);
  const name = (domain && DOMAIN_LABEL[domain]) || title || "";
  return name || "名前のないスレ";
}

/** Topos製品のカードを Topos司令塔へ回す宛先(登録簿の題名から引く。引けなければ null)。 */
function toposDestination(
  registry: readonly RegistryEntry[],
  domains: DomainCoordinators,
): CardDestination | null {
  const topos = commanderByTitleCached(registry, TOPOS_COMMANDER_TITLE);
  if (!topos) return null;
  return {
    id: topos,
    label: labelFor(topos, TOPOS_COMMANDER_TITLE, domains),
    reason: "domain",
    registered: false,
  };
}

/** 投函元が登録簿に居ないとき(司令塔本人か、記録がまだ無い)の宛先。 */
function routeWithoutPoster(
  threads: readonly string[],
  hint: string,
  registry: readonly RegistryEntry[],
  domains: DomainCoordinators,
  generalId: string | null,
): CardDestination {
  const alive = (id: string): boolean => {
    const r = registryIndex(registry).exact.get(id);
    return !r || !r.archived;
  };
  const self = threads
    .flatMap((t) => Object.values(domains).filter((c) => matchId(t, c)))
    .find((c) => alive(c));
  if (self) {
    // 登録簿にまだ載っていない総司令塔が投函した Topos製品のカードも、本人ではなく Topos司令塔へ
    // (登録簿に行がある場合は poster 側で同じ判定をしている。2026-11-06 出口レビュー3巡目 指摘1)
    if (generalId && self === generalId && isToposHint(hint)) {
      const topos = toposDestination(registry, domains);
      if (topos) return topos;
    }
    return { id: self, label: labelFor(self, null, domains), reason: "self", registered: false };
  }
  // 投函元が分からない/登録簿に居ない。Topos製品のカード(家族報告など)だけは、登録簿の
  // 題名からTopos司令塔を引いて届ける(2026-11-06 ユーザー再指摘)。それ以外は従来どおり
  // 別のスレへ流さない(fail-closed)。
  if (isToposHint(hint)) {
    const topos = toposDestination(registry, domains);
    if (topos) return topos;
  }
  // 投函元がたどれない → 総司令塔が引き取る(窓口など別のスレへは流さない。2026-11-06 ユーザー逐語
  // 「投稿元たどれないなら、総司令塔が引き取るってなってるでしょ」)。
  if (generalId) {
    return {
      id: generalId,
      label: `投函元不明 → ${labelFor(generalId, null, domains)}`,
      reason: "general",
      registered: false,
    };
  }
  return {
    id: null,
    label: "投函元不明(引き取る総司令塔も見つかりません)",
    reason: "unresolved",
    registered: false,
  };
}

/**
 * @param threads ノート frontmatter の `threads:`(短ID可)
 * @param hint 領域推定に使う文字列(ノート id・題名・legacy key をつないだもの)
 */
export function resolveCardDestination(
  threads: readonly string[],
  hint: string,
  ctx: RoutingContext,
): CardDestination {
  const { registry, domainCoordinators: domains } = ctx;
  const poster =
    threads.map((t) => findRegistryIndexed(registry, t)).find((r) => r !== null) ?? null;
  const generalId = domains.general ?? null;
  const toposRedirect = (): CardDestination | null => toposDestination(registry, domains);

  if (poster) {
    // 2026-11-06: 答えるのは投函元本人(子司令塔)。登録簿の親(窓口など)へは流さない。
    // 閉じているだけのスレは送れば再開する。アーカイブ済みのときは総司令塔が引き取る。
    if (!poster.archived) {
      // 投函元が総司令塔でも、Topos製品のカードは Topos司令塔と話す(2026-11-06 ユーザー逐語
      // 「総司令塔じゃなくて、Topos司令塔と話せるように」)。投函元が子スレ・子司令塔のときは
      // 文脈を持つ本人を優先する(従来どおり)。
      if (generalId && poster.agentId === generalId && isToposHint(hint)) {
        const topos = toposRedirect();
        if (topos) return topos;
      }
      return {
        id: poster.agentId,
        label: labelFor(poster.agentId, poster.title, domains),
        reason: "self",
        registered: true,
      };
    }
    // 投函元がアーカイブ済み: 登録簿の親(窓口など)・領域司令塔へは流さず、Topos製品なら Topos司令塔、
    // それ以外は総司令塔が引き取る。
    if (isToposHint(hint)) {
      const topos = toposRedirect();
      if (topos) return topos;
    }
  } else {
    return routeWithoutPoster(threads, hint, registry, domains, generalId);
  }
  if (generalId) {
    return {
      id: generalId,
      label: labelFor(generalId, null, domains),
      reason: "general",
      registered: poster !== null,
    };
  }
  return {
    id: null,
    label: "答えるスレを決められません",
    reason: "unresolved",
    registered: poster !== null,
  };
}
