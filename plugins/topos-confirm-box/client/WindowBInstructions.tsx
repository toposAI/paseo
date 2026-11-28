/**
 * 窓口Bのスレの右側の「ぼくの指示がいまどうなっているか」の面。
 *
 * 2026-10-30 08:08 ユーザー「とりあえず僕の指示をこのスレの右側で確認できるやつ、これ作ってよ / 指示が通ってるかわからん」
 * ／確認箱の回答「右側に一覧(PCは常時・iPhoneはボタンで開閉)で作る」。
 *
 * 2026-10-30 19:13 ユーザー「まとめて(タスク台帳を指示一覧へ1本にまとめる。タスク台帳の振り先・進み具合を
 * 指示一覧に移し、タスク台帳のボタンは消す)」: 各カードに項目ごとの振り先と進み具合(`routes`)を出す。
 *
 * 中身は `shared/contract.ts` の `windowbInstructionsRpc`(RPC の先の Python
 * `antigravity/utils/window_b_instruction_panel.py`)だけを読む。**ここから台帳・受信箱は書き換えない**。
 *
 * 出し方は**ワークスペース単位のパネル**(`locations: ["workspace","right"]`、`autoOpen`=窓口Bのスレ)。
 * PC は窓口Bのスレを開くと右カラムに出る(欄に別の物があれば隠さず後ろへ足す)。狭い画面は主ペイン
 * =全画面で、入口はヘッダのボタン「指示」(窓口Bのワークスペースでだけ出る)。押すたびにページの幅で
 * 置き場所を決め直す。一覧の読み出しが15分より前に止まっていれば、上部に「古い表示(時刻)」を赤で出す。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Dimensions, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  windowBInstructionsRpc,
  WINDOW_B_JOB_STATE,
  WINDOW_B_KIND,
  type WindowBInstruction,
  type WindowBInstructionsOutput,
} from "../shared/contract.js";
import { expandInstructionJobs } from "../shared/windowb-compact.js";
import {
  doneButtonText,
  emptyText,
  type ListMode,
  hiddenAutoText,
  jobChildStateText,
  jobCountLabel,
  jobCountText,
  jobDoneButtonText,
  jobEmptyText,
  keepLastOnFailure,
  NOTICE_MAX_LINES,
  ownerLine,
  stageText,
  noticeLines,
  joinTitleWords,
  paneLocation,
  routeText,
  rowTitle,
  visibleJobs,
  visibleRoutes,
  visibleRows,
  type WindowBJob,
  headCountText,
  staleNotice,
  truncationNote,
  WIDE_MIN_WIDTH,
  loadStoredSort,
  saveStoredSort,
  SORT_MODES,
  sortHint,
  sortLabel,
  sortNote,
  type SortMode,
} from "../shared/windowb-instructions.js";

/**
 * 末尾の「11/07 16:32(16時間前)」が、日付と時刻の間や括弧の前で折れて数文字だけ次の行に
 * 残らないよう、日時の部分ごと1語に繋ぐ(U+2060)。日時が無い行は括弧の中だけを繋ぐ。
 */
function keepAgoTogether(line: string): string {
  // \u672b\u5c3e\u306b\u7a7a\u767d\u304c\u4ed8\u304f\u884c\u3067\u3082\u540c\u3058\u3088\u3046\u306b\u6271\u3046(\u672b\u5c3e\u7a7a\u767d\u3067\u5224\u5b9a\u3092\u5916\u3059\u3068\u3001\u65e5\u4ed8\u3068\u6642\u523b\u306e\u9593\u304c
  // \u305d\u306e\u307e\u307e\u6298\u308c\u3066\u300c11/08\u300d/\u300c09:13(19\u5206\u524d)\u300d\u306b\u5272\u308c\u308b\u884c\u304c\u6b8b\u308b)\u3002
  const dated = line.match(/(\d{1,2}\/\d{1,2})\s+(\d{1,2}:\d{2}(?:\([^)]*\))?)\s*$/);
  if (dated) {
    const start = line.length - dated[0].length;
    const head = line.slice(0, start);
    // \u533a\u5207\u308a\u306f U+00A0(NBSP)\u306b\u3059\u308b\u3002\u3053\u306e\u884c\u306f white-space: pre-wrap \u306a\u306e\u3067\u3001\u666e\u901a\u306e\u7a7a\u767d\u3060\u3068
    // U+2060 \u3092\u631f\u3093\u3067\u3082\u7a7a\u767d\u306e\u76f4\u5f8c\u3067\u6539\u884c\u3067\u304d\u3066\u3057\u307e\u3046(\u5b9f\u6e2c: \u534a\u89d2\u30b9\u30da\u30fc\u30b9\u306e\u5f8c\u308d\u3067\u5272\u308c\u305f)\u3002
    const chunk = `${dated[1]}\u00a0${dated[2]}`;
    return head + Array.from(chunk).join("\u2060");
  }
  // \u65e5\u6642\u304c\u7121\u3044\u884c(\u62ec\u5f27\u3060\u3051)\u306f\u3001\u62ec\u5f27\u306e\u4e2d\u3092\u7e4b\u3044\u3067\u9589\u3058\u62ec\u5f27\u3060\u3051\u6b21\u884c\u306b\u843d\u3061\u306a\u3044\u3088\u3046\u306b\u3059\u308b\u3002
  const i = line.trimEnd().lastIndexOf("(");
  if (i < 0 || !line.trimEnd().endsWith(")")) return line;
  return line.slice(0, i) + "\u2060" + Array.from(line.slice(i)).join("\u2060");
}

export const WINDOWB_PANEL_ID = "window-b-instructions";
export const WINDOWB_PANEL_TITLE = "指示一覧";
export const WINDOWB_BUTTON_ID = "windowb-instructions";
const REFRESH_MS = 30_000;

/**
 * 選んだ並びの読み書き(2026-11-23 ユーザー「デフォルトで新しいものが上にして / 並び替えできるように」)。
 * localStorage が無い・壊れているときは既定(=新しい順)へ倒し、書けなくても一覧は動かす(覚えられないだけ)。
 */
function readStoredSort(): SortMode {
  return loadStoredSort(globalThis.localStorage);
}

function writeStoredSort(mode: SortMode): void {
  saveStoredSort(globalThis.localStorage, mode);
}

/**
 * 一覧を開く。PC 幅は右カラム、狭い画面は主ペイン(全画面。戻ると元の会話に戻る)。
 * 開けなかった(レイアウト未読み込みなど)ときは false を返すだけで、押したのに何も起きない状態を作らないよう、
 * 呼び出し側が知らせを出す。
 */
export function openWindowBInstructions(
  openPanel: (id: string, options: { location: "right" | "workspace" }) => void,
  workspaceId: string,
  onError?: () => void,
): boolean {
  try {
    openPanel(WINDOWB_PANEL_ID, {
      location: paneLocation(Dimensions.get("window").width),
    });
  } catch (e) {
    console.warn("[topos] window B instructions were not opened", workspaceId, e);
    onError?.();
    return false;
  }
  return true;
}

// ---------------------------------------------------------------- 一覧のデータ

/**
 * 一覧を30秒毎に引く。失敗したときは**前回の一覧を残して**知らせだけ出す(取れない瞬間に空にすると、
 * 指示が消えた=指示が通った、と読めてしまう)。
 */
function useInstructions(): {
  data: WindowBInstructionsOutput | null;
  error: string | null;
} {
  const list = useRpc(windowBInstructionsRpc);
  const [state, setState] = useState<{
    data: WindowBInstructionsOutput | null;
    error: string | null;
  }>({
    data: null,
    error: null,
  });
  useEffect(() => {
    let alive = true;
    const apply = (
      next: { ok: true; data: WindowBInstructionsOutput } | { ok: false; error: string },
    ) => {
      if (alive) setState((prev) => keepLastOnFailure(prev.data, next));
    };
    const tick = () =>
      list({ limit: 100 })
        .then((data) => apply({ ok: true, data: expandInstructionJobs(data) }))
        .catch((e: unknown) =>
          apply({ ok: false, error: e instanceof Error ? e.message : String(e) }),
        );
    void tick();
    const timer = setInterval(tick, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [list]);
  return state;
}

// ---------------------------------------------------------------- 行

const ALERT_TEXT: Record<string, string> = {
  no_reply: "送ってから10分、返事が無い",
  unassigned: "担当が1時間たっても決まっていない",
};

/** 閉じたカードの状態語に添える、赤の短い理由(長い文は開いたときだけ)。 */
const ALERT_SHORT: Record<string, string> = { no_reply: "返事なし", unassigned: "担当未定" };

/** 状態の文字の色。赤=返事なし/担当未定(alert)、橙=台帳にない・未投函・届いたか不明・知らない語、他は状態ごと。 */
function kindColor(c: PluginTheme["colors"], kind: string, urgent: boolean, warn: boolean): string {
  if (urgent) return c.statusDanger;
  if (warn) return c.statusWarning;
  if (kind === WINDOW_B_KIND.unknown || kind === WINDOW_B_KIND.noReply) return c.statusWarning;
  if (kind === WINDOW_B_KIND.reportPending) return c.statusWarning;
  if (kind === WINDOW_B_KIND.done) return c.statusSuccess;
  if (kind === WINDOW_B_KIND.judgment) return c.accent;
  return c.foreground;
}

/** 枠の色: 赤(要対応) > 橙(止まっている) > 通常。 */
function borderOf(c: PluginTheme["colors"], urgent: boolean, stalled: boolean): string {
  if (urgent) return c.statusDanger;
  return stalled ? c.statusWarning : c.border;
}

/** 知っている語か(Python が語を足したら、読めなくするのではなく橙で出す)。 */
function isKnownKind(kind: string): boolean {
  return (Object.values(WINDOW_B_KIND) as string[]).includes(kind);
}

/** 1行。赤=返事なし/担当未定、橙=台帳に載っていない。それ以外は状態の文字で見せる。 */
function Row({
  item,
  colors: c,
  now,
}: {
  item: WindowBInstruction;
  colors: PluginTheme["colors"];
  now: number;
}) {
  // 既定は日付とタイトル(1行)だけ。押すと全文・振り先と進み具合・赤の理由が開き、もう一度押すと閉じる。
  // 開閉はカードごとの状態で、30秒ごとの引き直しでは閉じない(key=item.key で同じカードを引き継ぐ)。
  const [open, setOpen] = useState(false);
  const toggleOpen = useCallback(() => setOpen((v) => !v), []);
  const a11yState = useMemo(() => ({ expanded: open }), [open]);
  const routes = useMemo(() => visibleRoutes(item.routes, open), [item.routes, open]);
  const urgent = item.alert !== null;
  const warn = item.warn !== null || !isKnownKind(item.kind);
  // 止まっている(進行中で長く動きがない)は橙の太枠で目立たせる。完了は止まりに数えない。
  const stalled = item.stalled === true && item.kind !== WINDOW_B_KIND.done;
  const accent =
    stalled && !urgent && !warn ? c.statusWarning : kindColor(c, item.kind, urgent, warn);
  const s = useMemo(
    () => ({
      card: {
        backgroundColor: c.surface1,
        borderColor: borderOf(c, urgent, stalled),
        borderLeftColor: accent,
        borderWidth: urgent || warn || stalled ? 2 : 1,
        borderLeftWidth: 4,
        borderRadius: 8,
        padding: 8,
        gap: 3,
      },
      head: { flexDirection: "row" as const, justifyContent: "space-between" as const, gap: 8 },
      time: { color: c.foregroundMuted, fontSize: 12 },
      kind: { color: accent, fontSize: 12, fontWeight: "700" as const },
      // 折り返しの最後の行に1〜2文字だけ残る(「…必須をやめ／る」)と読みにくいので、
      // Web では行の長さをならす(CSS の text-wrap: balance)。RN の型に無いので Web だけに足す。
      title: Platform.select({
        web: {
          color: c.foreground,
          fontSize: 14,
          // text-wrap: balance は行の長さをならすが、日本語は語の間に空白が無いので「ボタ/ン」の
          // ように語の途中で割れる(2026-11-07 指摘)。語中で折らない指定は CSS では効かなかったので、
          // 題の字を語ごとに繋いで渡す(shared の joinTitleWords)。
          textWrap: "balance" as const,
          lineBreak: "strict" as const,
        },
        default: { color: c.foreground, fontSize: 14 },
      }),
      meta: { color: c.foregroundMuted, fontSize: 12 },
      alert: { color: c.statusDanger, fontSize: 12, fontWeight: "600" as const },
      verbatim: {
        color: c.foregroundMuted,
        fontSize: 12,
        borderTopColor: c.border,
        borderTopWidth: 1,
        paddingTop: 4,
      },
    }),
    [c, accent, urgent, warn, stalled],
  );
  return (
    <Pressable
      style={s.card}
      testID={`windowb-row-${item.key}`}
      accessibilityRole="button"
      accessibilityState={a11yState}
      onPress={toggleOpen}
    >
      <View style={s.head}>
        <Text style={s.time}>{item.atText}</Text>
        <Text style={s.kind}>
          {stageText(item)}
          {item.alert ? ` ・ ${ALERT_SHORT[item.alert] ?? "要確認"}` : ""}
          {stalled ? " ・ 止まっている" : ""}
        </Text>
      </View>
      <Text style={s.title}>{joinTitleWords(rowTitle(item))}</Text>
      <Text style={s.meta} testID={`windowb-owner-${item.key}`}>
        {keepAgoTogether(ownerLine(item, now))}
      </Text>
      {open && item.detail ? <Text style={s.meta}>{item.detail}</Text> : null}
      {open
        ? routes.shown.map((r) => (
            <Text
              key={`${r.no}-${r.summary}`}
              style={s.meta}
              testID={`windowb-route-${item.key}-${r.no}`}
            >
              {routeText(r)}
            </Text>
          ))
        : null}
      {open && item.alert ? (
        <Text style={s.alert}>{ALERT_TEXT[item.alert] ?? item.alertReason}</Text>
      ) : null}
      {open ? (
        <Text style={s.verbatim} selectable testID={`windowb-verbatim-${item.key}`}>
          {item.text}
        </Text>
      ) : null}
    </Pressable>
  );
}

// ---------------------------------------------------------------- 仕事の行(2026-11-09)

/** 仕事の状態の色。橙=止まっている、青=ユーザー待ち、緑=済み、他は通常の文字色。 */
function jobColor(c: PluginTheme["colors"], state: string): string {
  if (state === WINDOW_B_JOB_STATE.stalled) return c.statusWarning;
  if (state === WINDOW_B_JOB_STATE.waiting) return c.accent;
  if (state === WINDOW_B_JOB_STATE.done) return c.statusSuccess;
  return c.foreground;
}

/** 行の枠。要確認(赤)→止まっている(橙)→既定 の順。入れ子の三項を避けてここに置く。 */
function jobBorderColor(c: PluginTheme["colors"], urgent: boolean, stalled: boolean): string {
  if (urgent) return c.statusDanger;
  if (stalled) return c.statusWarning;
  return c.border;
}

/** 担当スレの行。題が見出しと同じ(URLだけの指示でスレ題名を見出しにした場合)なら繰り返さない。 */
function jobOwnerLine(job: WindowBJob): string | null {
  const a = job.assigneeText || "";
  if (!a) return "(担当未定)";
  // 無題のスレはどれも同じ表示になり、行ごとの情報を何も足さない(2026-11-09 実画面で284行)。
  // 制御用の短縮IDを出さない代わりの「無題のスレ」も、担当欄では省く。
  if (a === "無題のスレ") return null;
  const bare = a.replace(/…/g, "");
  return bare && job.title.startsWith(bare) ? null : a;
}

/**
 * 1行=1つの仕事(依頼ID・担当スレ)。同じ子スレに振られた複数の指示は、押すと子として並ぶ。
 * 指示の数だけ行が増えないので、一覧の行数が「動いている仕事」の数になる(2026-11-09 依頼)。
 */
function JobRow({ job, colors: c }: { job: WindowBJob; colors: PluginTheme["colors"] }) {
  const [open, setOpen] = useState(false);
  const toggleOpen = useCallback(() => setOpen((v) => !v), []);
  const a11yState = useMemo(() => ({ expanded: open }), [open]);
  const urgent = job.alert !== null && job.alert !== undefined;
  const warn = job.warn !== null;
  const stalled = job.state === WINDOW_B_JOB_STATE.stalled;
  const accent = jobColor(c, job.state);
  const countLabel = jobCountLabel(job);
  const owner = jobOwnerLine(job);
  const s = useMemo(
    () => ({
      card: {
        backgroundColor: c.surface1,
        borderColor: jobBorderColor(c, urgent, stalled),
        borderLeftColor: accent,
        borderWidth: urgent || stalled || warn ? 2 : 1,
        borderLeftWidth: 4,
        borderRadius: 8,
        padding: 8,
        gap: 3,
      },
      head: {
        flexDirection: "row" as const,
        justifyContent: "space-between" as const,
        alignItems: "center" as const,
        gap: 8,
      },
      badgeRow: { flexDirection: "row" as const, alignItems: "center" as const, gap: 6 },
      badge: {
        color: accent,
        borderColor: accent,
        borderWidth: 1,
        borderRadius: 4,
        paddingVertical: 1,
        paddingHorizontal: 5,
        fontSize: 11,
        fontWeight: "700" as const,
      },
      count: { color: c.foregroundMuted, fontSize: 11 },
      time: { color: c.foregroundMuted, fontSize: 12 },
      // 1時間を超えた進行中の行は、時刻と経過を警告色にする(2026-11-10 ユーザー「1時間超えてるのいっぱいある」)。
      timeOverdue: { color: c.statusWarning, fontSize: 12, fontWeight: "600" as const },
      title: Platform.select({
        web: {
          color: c.foreground,
          fontSize: 14,
          textWrap: "balance" as const,
          lineBreak: "strict" as const,
        },
        default: { color: c.foreground, fontSize: 14 },
      }),
      meta: { color: c.foregroundMuted, fontSize: 12 },
      alert: { color: c.statusDanger, fontSize: 12, fontWeight: "600" as const },
      reason: { color: c.statusWarning, fontSize: 12 },
      child: {
        borderTopColor: c.border,
        borderTopWidth: 1,
        paddingTop: 5,
        marginTop: 2,
        gap: 2,
      },
      childHead: {
        flexDirection: "row" as const,
        justifyContent: "space-between" as const,
        gap: 8,
      },
      childState: { color: c.foregroundMuted, fontSize: 11, fontWeight: "600" as const },
      verbatim: { color: c.foregroundMuted, fontSize: 12 },
    }),
    [c, accent, urgent, warn, stalled],
  );
  return (
    <Pressable
      style={s.card}
      testID={`windowb-job-${job.key}`}
      accessibilityRole="button"
      accessibilityState={a11yState}
      onPress={toggleOpen}
    >
      <View style={s.head}>
        <View style={s.badgeRow}>
          <Text style={s.badge}>{job.stateText}</Text>
          {countLabel ? <Text style={s.count}>{countLabel}</Text> : null}
        </View>
        {/* 時刻は「指示した時刻」。更新の時刻は出さない(2026-11-10 ユーザー「指示をした時間を表示してよ」)。 */}
        <Text style={job.overdue ? s.timeOverdue : s.time}>
          {job.atText ?? ""}
          {job.elapsedText ? `・${job.elapsedText}経過` : ""}
        </Text>
      </View>
      <Text style={s.title}>{joinTitleWords(job.title)}</Text>
      {/* 1時間を超えた進行中の行は、閉じていても遅れの理由と見込みを出す(2026-11-10 窓口 Opus の判断3)。 */}
      {job.overdue && job.delayText ? (
        <Text style={s.reason} testID={`windowb-job-delay-${job.key}`}>
          {job.delayText}
        </Text>
      ) : null}
      {owner ? (
        <Text style={s.meta} testID={`windowb-job-owner-${job.key}`}>
          {keepAgoTogether(owner)}
        </Text>
      ) : null}
      {open && stalled && job.stalledReason ? (
        <Text style={s.reason}>{job.stalledReason}</Text>
      ) : null}
      {open && urgent ? (
        <Text style={s.alert}>{job.alertReason || ALERT_TEXT[job.alert!] || "要確認"}</Text>
      ) : null}
      {open
        ? job.children.map((ch) => (
            <View key={ch.key} style={s.child} testID={`windowb-job-child-${ch.key}`}>
              <View style={s.childHead}>
                <Text style={s.childState}>{jobChildStateText(ch)}</Text>
                <Text style={s.time}>{ch.atText ?? ""}</Text>
              </View>
              {ch.detail ? <Text style={s.meta}>{ch.detail}</Text> : null}
              {ch.text ? (
                <Text style={s.verbatim} selectable testID={`windowb-job-text-${ch.key}`}>
                  {ch.text}
                </Text>
              ) : null}
            </View>
          ))
        : null}
    </Pressable>
  );
}

/** 一覧の中身(仕事の行)。読み込み前・0件もここで面倒を見る。 */
function JobListBody({
  data,
  error,
  mode,
  jobs,
  rows,
  colors: c,
  now,
}: {
  data: WindowBInstructionsOutput | null;
  error: string | null;
  mode: ListMode;
  jobs: WindowBJob[];
  rows: WindowBInstruction[];
  colors: PluginTheme["colors"];
  now: number;
}) {
  const muted = useMemo(() => ({ color: c.foregroundMuted, fontSize: 12 }), [c]);
  if (!data) {
    return error ? null : <Text style={muted}>読み込み中…</Text>;
  }
  if (data.jobs) {
    if (jobs.length === 0) {
      return (
        <Text style={muted} testID="windowb-jobs-empty">
          {jobEmptyText(mode)}
        </Text>
      );
    }
    return (
      <>
        {jobs.map((job) => (
          <JobRow key={job.key} job={job} colors={c} />
        ))}
      </>
    );
  }
  if (rows.length === 0) {
    return <Text style={muted}>{emptyText(mode)}</Text>;
  }
  return (
    <>
      {rows.map((item) => (
        <Row key={item.key} item={item} colors={c} now={now} />
      ))}
    </>
  );
}

/** 一覧の頭に出す注意書き(読めない・古い・隠した自動送信など)。 */
function panelNotice(
  data: WindowBInstructionsOutput | null,
  error: string | null,
  truncated: string | null,
  style: { noticeBox: object; notice: object; error: object },
): React.ReactElement | null {
  if (error) {
    return (
      <Text style={style.error}>
        いま読めません({error}){data ? "。下は前回読めた内容です" : ""}
      </Text>
    );
  }
  if (!data || data.notices.length === 0) return null;
  // 技術的な説明をそのまま並べると一覧の頭が埋まるので、短い行に直して出す。
  // 切り詰めの注記(灰色1行)と合わせて注意書き全体が2行に収まるよう、残り行数を渡す。
  return (
    <View style={style.noticeBox} testID="windowb-notices">
      {noticeLines(data.notices, truncated ? 1 : NOTICE_MAX_LINES).map((line) => (
        <Text key={line} style={style.notice}>
          {line}
        </Text>
      ))}
    </View>
  );
}

// ---------------------------------------------------------------- 一覧の面

/**
 * 一覧の面。置き場所はホストが決めるので、右カラムでも主ペインでも同じ一覧を出す(読み取り専用)。
 */
export function WindowBInstructionsPanel({ theme }: { theme: PluginTheme }) {
  const { data, error } = useInstructions();
  // 「古い表示」は時間で変わるので、1分ごとに時計を進めて見直す(引けている間は普通は出ない)。
  const [now, setNow] = useState(() => Date.now());
  // 右カラム(PC幅)か全画面(狭い幅)かで、見出しの重複を避ける。
  const wide = Dimensions.get("window").width >= WIDE_MIN_WIDTH;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  // 既定は完了を隠す。「完了だけ」ボタンで直近3日の完了だけを見せる(2026-10-30 ユーザー指示)
  const [mode, setMode] = useState<ListMode>("active");
  // 並びは既定=新しい順。選んだ並びは端末に覚える(2026-11-23 ユーザー指示)。
  const [sort, setSort] = useState<SortMode>(readStoredSort);
  const chooseSort = useCallback((next: SortMode) => {
    setSort(next);
    writeStoredSort(next);
  }, []);
  const rows = useMemo(() => visibleRows(data, mode, sort), [data, mode, sort]);
  const toggleMode = useCallback(() => setMode((m) => (m === "done" ? "active" : "done")), []);
  const doneCount = data ? data.items.filter((i) => i.kind === WINDOW_B_KIND.done).length : 0;
  // 2026-11-09 から、一覧は「仕事(依頼ID・担当スレ)単位」。同じ仕事に振られた指示は1行に畳む。
  // 古いサーバ(jobs を返さない)は従来どおり指示ごとの行を出す。
  const hasJobs = !!data?.jobs;
  const jobRows = useMemo(() => visibleJobs(data, mode, sort), [data, mode, sort]);
  const jobDoneCount = data?.jobsDone ?? 0;
  const c = theme.colors;
  const s = useMemo(
    () => ({
      root: { flex: 1, backgroundColor: c.surface0 },
      head: { padding: 10, gap: 4, borderBottomColor: c.border, borderBottomWidth: 1 },
      headRow: { flexDirection: "row" as const, justifyContent: "space-between" as const, gap: 8 },
      headTitle: { color: c.foreground, fontSize: 14, fontWeight: "700" as const },
      muted: { color: c.foregroundMuted, fontSize: 12 },
      noticeBox: { gap: 1 },
      notice: { color: c.statusWarning, fontSize: 12 },
      error: { color: c.statusDanger, fontSize: 12 },
      stale: {
        color: c.statusDanger,
        backgroundColor: c.surface1,
        borderColor: c.statusDanger,
        borderWidth: 2,
        borderRadius: 6,
        paddingVertical: 6,
        paddingHorizontal: 8,
        fontSize: 14,
        fontWeight: "700" as const,
      },
      list: { padding: 10, gap: 8 },
      toggle: {
        alignSelf: "flex-start" as const,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 6,
        paddingVertical: 4,
        paddingHorizontal: 10,
        backgroundColor: c.surface1,
      },
      toggleText: { color: c.foreground, fontSize: 13 },
      // 並びの切り替えは既存の「完了だけ」と同じ行・同じ大きさに並べる(専用の行を増やさない)。
      toggleRow: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        alignItems: "center" as const,
        gap: 6,
      },
      sortGroup: { flexDirection: "row" as const, alignItems: "center" as const, gap: 4 },
      sortButton: {
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 6,
        paddingVertical: 4,
        paddingHorizontal: 10,
        backgroundColor: c.surface1,
      },
      sortButtonOn: { borderColor: c.foreground, borderWidth: 2, backgroundColor: c.surface2 },
      sortText: { color: c.foreground, fontSize: 13 },
      sortTextOn: { color: c.foreground, fontSize: 13, fontWeight: "700" as const },
    }),
    [c],
  );
  // 並びの切り替え3つ分の見た目・読み上げ・押したときの動き。JSX の属性で配列や関数をその場で作らずに
  // 済ませるため、並びが変わったときだけ作り直す(押した機能の判定は oxlint の react-perf)。
  const sortButtons = useMemo(
    () =>
      SORT_MODES.map((m) => {
        const on = sort === m;
        return {
          mode: m,
          style: on ? [s.sortButton, s.sortButtonOn] : s.sortButton,
          textStyle: on ? s.sortTextOn : s.sortText,
          // 押されている=選んでいる。RN Web がこの state を aria-selected/aria-pressed に載せる。
          state: { selected: on, pressed: on },
          label: `並び: ${sortLabel(m)}${on ? "(選択中)" : ""}。${sortHint(m)}`,
          labelShort: sortLabel(m),
          onPress: () => chooseSort(m),
        };
      }),
    [sort, s, chooseSort],
  );
  // 一覧の読み出し時刻(`generatedAt`)から15分たっていたら、一覧の一番上に目立つ色で出す。時計は1分ごとに
  // 進めて見直す(引けている間は普通は出ない)。
  const stale = data ? staleNotice(data, now) : null;
  // PC幅は会話の上の帯が「指示 N件・赤N」を出しているので、件数はここで繰り返さない。
  // 仕事の行を出すときは、帯の「指示N件」とは別物なので、仕事の数(止まっている/ユーザー待ち/進行中)を出す。
  const headCount = hasJobs ? jobCountText(data) : headCountText(data, wide);
  // 仕事の行は limit で切らない(切ると「済み(n件)」の件数と行数が食い違う)ので、注記は従来の行だけ。
  const truncated: string | null = data && !hasJobs ? truncationNote(data, wide) : null;
  // 指示の行の新しい順では赤が日時に関係なく先頭に来るので、帯・見出しと別に1行で案内する(他は出さない)。
  const sortNoteText = sortNote(sort, hasJobs);
  const notice = panelNotice(data, error, truncated, s);
  const hiddenAuto = hiddenAutoText(data);
  const truncate = truncated ? <Text style={s.muted}>{truncated}</Text> : null;
  return (
    <View style={s.root} testID="windowb-instructions">
      {stale ? (
        <Text style={s.stale} testID="windowb-stale" accessibilityLiveRegion="polite">
          {stale}
        </Text>
      ) : null}
      <View style={s.head}>
        <View style={s.headRow}>
          {/* PC幅はパネルの見出し(タブ)が「指示一覧」を出しているので、本文では繰り返さない。
              狭い画面は全画面で開くので、タブが無く、ここに題が要る。 */}
          {wide ? null : <Text style={s.headTitle}>{WINDOWB_PANEL_TITLE}</Text>}
          {headCount ? <Text style={s.muted}>{headCount}</Text> : null}
        </View>
        {data && data.warns > 0 ? (
          <Text style={s.muted}>
            橙=受信箱には届いているが、依頼台帳に載っていないか、判断が確認箱に投函されていない(状態を引けない)
          </Text>
        ) : null}
        <View style={s.toggleRow}>
          <Pressable
            style={s.toggle}
            testID="windowb-done-toggle"
            accessibilityRole="button"
            onPress={toggleMode}
          >
            <Text style={s.toggleText}>
              {hasJobs ? jobDoneButtonText(mode, jobDoneCount) : doneButtonText(mode, doneCount)}
            </Text>
          </Pressable>
          {/* 並びの切り替え。押すたびにその並びへ切り替わる(選んでいるものは太い枠で示す)。
              押せる要素は必ず `button`(role つきの div にしない): ペインは押した先がボタンでないと
              「ペイン選択」の処理へ回し、要素を差し替えて click を落とす(2026-11-23 実測)。
              role="radio" の div では押しても切り替わらなかった。 */}
          <View style={s.sortGroup} testID="windowb-sort">
            {sortButtons.map((b) => (
              <Pressable
                key={b.mode}
                style={b.style}
                testID={`windowb-sort-${b.mode}`}
                accessibilityRole="button"
                accessibilityState={b.state}
                accessibilityLabel={b.label}
                onPress={b.onPress}
              >
                <Text style={b.textStyle}>{b.labelShort}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        {sortNoteText ? (
          <Text style={s.muted} testID="windowb-sort-note">
            {sortNoteText}
          </Text>
        ) : null}
        {hiddenAuto ? (
          <Text style={s.muted} testID="windowb-hidden-auto">
            {hiddenAuto}
          </Text>
        ) : null}
        {truncate}
        {notice}
      </View>
      <ScrollView contentContainerStyle={s.list}>
        <JobListBody
          data={data}
          error={error}
          mode={mode}
          jobs={jobRows}
          rows={rows}
          colors={c}
          now={now}
        />
      </ScrollView>
    </View>
  );
}
