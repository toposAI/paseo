/**
 * サイドバー下端・**使用量の表示の真上**の「いま子スレをどこで立てるか」の1行(2026-11-24 ユーザー指示
 * 台帳 ui-62740be966)。押すと選べる候補(Claude / OpenCodeGo / Fable …)を開き、選ぶと既定の起動先が変わる。
 *
 * 決めるのは Python 1本(`scripts/child_provider_mode.py show|set`)で、確認箱プラグインの RPC
 * (`topos.spawn-provider.show|set`)を通して呼ぶ。この画面はファイルを書かない。候補は Python が決めた
 * 有効なものだけ(status の要らない先は出さない)。従量課金の候補は一度押して確かめ、もう一度押したら切り替える。
 * 1分ごとに読み直す(別のスレで既定が変わっても画面が追いつく)。返事待ちと一時の失敗は「確認中」で
 * 数秒後に読み直し、続けて失敗したら「読めない」と出す(`spawn-provider-read.ts`。空欄にして黙って消さない)。プラグインが無ければ何も出さない。文言はサーバーが作る(表示の規則の正本は
 * プラグインの `shared/spawn-provider.ts`)。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  Text,
  View,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
  type StyleProp,
  type TextStyle,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useInstalledPlugins } from "@/plugins/registry";
import {
  CHECKING_LINE,
  INITIAL_SPAWN_READ,
  REFRESH_MS,
  UNREADABLE_LINE,
  nextSpawnRead,
  pollSpawnProvider,
  spawnReadDelay,
  spawnReadStatus,
  type SpawnReadState,
  type SpawnReadStatus,
} from "./spawn-provider-read";

const PLUGIN_ID = "topos-confirm-box";
/** 「一度確かめ」の有効時間。過ぎたらもう一度押させる(閉じて開き直しても消える)。 */
const ARMED_MS = 10_000;

/**
 * プラグインの RPC 名(正本: plugins/topos-confirm-box/shared/contract.ts)。引数の検査はプラグイン側
 * (defineRpc の input)が行うので、ここは名前だけを持つ(契約オブジェクトを持ち込むとプラグインの
 * zod がアプリのバンドルへ入るため)。
 */
const SHOW_RPC = "topos.spawn-provider.show";
const SET_RPC = "topos.spawn-provider.set";
const REVIEW_SET_RPC = "topos.spawn-provider.review-set";
const BILLING_SET_RPC = "topos.spawn-provider.billing-set";

type Invoke = (method: string, input: unknown) => Promise<unknown>;

interface OptionRow {
  name: string;
  label: string;
  detail: string;
  current: boolean;
  option_text: string;
}

interface Candidate extends OptionRow {
  metered: boolean;
}

/** 日時点検の候補は従量の別が無く、サーバも metered を返さない。 */
type ReviewCandidate = OptionRow;

/** 課金切替の候補。Batch は従量のため metered=true(2度押しで確かめる)。 */
type BillingCandidate = OptionRow & { metered: boolean };

interface SpawnProviderShow {
  ok: boolean;
  line: string;
  review_line: string | null;
  review_candidates?: ReviewCandidate[];
  ui_line: string | null;
  candidates: Candidate[];
  running?: { line: string; mismatch: number };
  status?: { line: string; alert: boolean };
  review_billing_line?: string;
  daily_billing_line?: string;
  review_billing_current?: "batch" | "subscription" | null;
  daily_billing_current?: "batch" | "subscription" | null;
  review_billing_candidates?: BillingCandidate[];
  daily_billing_candidates?: BillingCandidate[];
  error?: string;
}

interface SpawnProviderSet {
  ok: boolean;
  code: number;
  tone: "ok" | "error";
  message: string;
  needs_confirm?: boolean;
  show?: SpawnProviderShow;
}

/**
 * The line directly above Usage: where the next child thread spawns, and the candidates to switch to.
 * Renders nothing when the confirm-box plugin (which owns the RPC) is not installed.
 */
export function SpawnProviderItem() {
  const plugin = useInstalledPlugins().find((p) => p.id === PLUGIN_ID);
  const invoke = plugin?.invoke as Invoke | undefined;
  const [readState, setReadState] = useState<SpawnReadState<SpawnProviderShow>>(INITIAL_SPAWN_READ);
  // 読み直しの間隔を決めるのに最新の状態が要るので、参照にも持つ。
  const readRef = useRef<SpawnReadState<SpawnProviderShow>>(INITIAL_SPAWN_READ);
  // 切り替えのたびに進め、読み直しを最初からやり直す(切り替え前の読み取りの返事を捨てる)。
  const [generation, setGeneration] = useState(0);
  const generationRef = useRef(0);
  const [open, setOpen] = useState(false);
  // 従量課金の「一度確かめ」は時刻つき。押してから10秒で失効し、候補が変われば捨てる。
  const [armed, setArmed] = useState<{ name: string; at: number } | null>(null);
  const [notice, setNotice] = useState<SpawnProviderSet | null>(null);
  const [busy, setBusy] = useState(false);
  // 候補の並びの指紋。読むたびに変わったら確かめをやり直させる(参照は使うが描画には使わない)。
  const signatureRef = useRef("");

  const apply = useCallback((value: SpawnProviderShow | null) => {
    const signature = value ? value.candidates.map((c) => c.name).join(",") : "";
    if (signature !== signatureRef.current) {
      signatureRef.current = signature;
      setArmed(null);
    }
    readRef.current = nextSpawnRead(readRef.current, value);
    setReadState(readRef.current);
    return spawnReadDelay(readRef.current);
  }, []);

  useEffect(() => {
    if (!invoke) return undefined;
    return pollSpawnProvider(
      () => invoke(SHOW_RPC, {}) as Promise<SpawnProviderShow>,
      // 切り替え後、この繰り返しが止まる前に届いた古い返事は捨てる。
      (value) => (generation === generationRef.current ? apply(value) : REFRESH_MS),
    );
  }, [invoke, apply, generation]);

  const toggleOpen = useCallback(() => {
    // 開き直しは「一度確かめ」のやり直し(閉じた間に押した分を引き継がない)。
    setArmed(null);
    setOpen((v) => !v);
  }, []);

  const choose = useCallback(
    async (row: Candidate) => {
      if (!invoke || busy) return;
      // 従量課金の候補は、同じ候補を10秒以内に続けて押したときだけ切り替える。
      const confirmed =
        armed !== null && armed.name === row.name && Date.now() - armed.at < ARMED_MS;
      if (row.metered && !confirmed) {
        setArmed({ name: row.name, at: Date.now() });
        setNotice({
          ok: false,
          code: 2,
          tone: "ok",
          message: `${row.label} は従量課金です。もう一度押すと切り替えます`,
        });
        return;
      }
      setBusy(true);
      try {
        const res = (await invoke(SET_RPC, {
          name: row.name,
          confirm_metered: row.metered,
        })) as SpawnProviderSet;
        generationRef.current += 1;
        setGeneration(generationRef.current);
        if (res.show) apply(res.show);
        setNotice(res);
        setOpen(false);
      } catch (e) {
        setNotice({
          ok: false,
          code: 2,
          tone: "error",
          message: `切り替えできず: ${e instanceof Error ? e.message : String(e)}`,
        });
      } finally {
        setArmed(null);
        setBusy(false);
      }
    },
    [invoke, busy, armed, apply],
  );

  const chooseReview = useCallback(
    async (row: ReviewCandidate) => {
      if (!invoke || busy) return;
      setBusy(true);
      try {
        const res = (await invoke(REVIEW_SET_RPC, { name: row.name })) as SpawnProviderSet;
        generationRef.current += 1;
        setGeneration(generationRef.current);
        if (res.show) apply(res.show);
        setNotice(res);
        setOpen(false);
      } catch (e) {
        setNotice({
          ok: false,
          code: 2,
          tone: "error",
          message: `切り替えできず: ${e instanceof Error ? e.message : String(e)}`,
        });
      } finally {
        setBusy(false);
      }
    },
    [invoke, busy, apply],
  );

  const chooseBilling = useCallback(
    async (target: "review" | "daily", row: BillingCandidate) => {
      if (!invoke || busy) return;
      // Batch は従量のため、同じ候補を10秒以内に続けて押したときだけ切り替える(起動先の切替と同じ armed 方式)。
      const armKey = `billing:${target}:${row.name}`;
      const confirmed = armed !== null && armed.name === armKey && Date.now() - armed.at < ARMED_MS;
      if (row.metered && !confirmed) {
        setArmed({ name: armKey, at: Date.now() });
        setNotice({
          ok: false,
          code: 2,
          tone: "ok",
          message: `${row.label} は従量課金です。もう一度押すと切り替えます`,
        });
        return;
      }
      setBusy(true);
      try {
        const res = (await invoke(BILLING_SET_RPC, { target, name: row.name })) as SpawnProviderSet;
        generationRef.current += 1;
        setGeneration(generationRef.current);
        if (res.show) apply(res.show);
        setNotice(res);
        setOpen(false);
      } catch (e) {
        setNotice({
          ok: false,
          code: 2,
          tone: "error",
          message: `切り替えできず: ${e instanceof Error ? e.message : String(e)}`,
        });
      } finally {
        setArmed(null);
        setBusy(false);
      }
    },
    [invoke, busy, armed, apply],
  );

  if (!plugin) return null;
  const status = spawnReadStatus(readState);
  const show = status === "ready" ? readState.value : null;
  const candidates = readState.value?.candidates ?? [];

  return (
    <View style={styles.container} testID="sidebar-spawn-provider">
      <Trigger show={show} status={status} open={open} onPress={toggleOpen} />
      {open ? (
        <Options
          rows={candidates}
          reviewRows={show?.review_candidates ?? []}
          status={status}
          busy={busy}
          onChoose={choose}
          onChooseReview={chooseReview}
          reviewBillingRows={show?.review_billing_candidates ?? []}
          dailyBillingRows={show?.daily_billing_candidates ?? []}
          onChooseBilling={chooseBilling}
        />
      ) : null}
      {notice ? <Notice notice={notice} /> : null}
    </View>
  );
}

// 数字+単位(18分・1時間)と「日時点検」の途中で折り返さない(語結合子 U+2060)。
const WORD_JOINER = "\u2060";
function noBreak(text: string): string {
  return text
    .replace(/(\d)(分|時間|件|回)/g, `$1${WORD_JOINER}$2`)
    .replace(/日時点検/g, ["日", "時", "点", "検"].join(WORD_JOINER));
}

function triggerLabel(line: string, show: SpawnProviderShow | null): string {
  return [
    line,
    show?.review_line,
    show?.review_billing_line,
    show?.daily_billing_line,
    show?.running?.line,
    show?.status?.line,
  ]
    .filter(Boolean)
    .join(" ");
}

// 課金の行・停止状態の行・走行中の内訳(止まっている/食い違うときは赤字)。
function ExtraLines({ show, uiStyle }: { show: SpawnProviderShow; uiStyle: StyleProp<TextStyle> }) {
  const {
    running,
    status,
    review_billing_line: reviewBilling,
    daily_billing_line: dailyBilling,
  } = show;
  const statusStyle = useMemo(
    () => [styles.text, status?.alert && styles.mismatch],
    [status?.alert],
  );
  const mismatched = (running?.mismatch ?? 0) > 0;
  const runningStyle = useMemo(() => [styles.text, mismatched && styles.mismatch], [mismatched]);
  return (
    <>
      {reviewBilling ? (
        <Text numberOfLines={1} style={uiStyle} testID="sidebar-spawn-provider-review-billing">
          {reviewBilling}
        </Text>
      ) : null}
      {dailyBilling ? (
        <Text numberOfLines={1} style={uiStyle} testID="sidebar-spawn-provider-daily-billing">
          {dailyBilling}
        </Text>
      ) : null}
      {status ? (
        <Text numberOfLines={2} style={statusStyle} testID="sidebar-spawn-provider-status">
          {status.line}
        </Text>
      ) : null}
      {running ? (
        <Text numberOfLines={4} style={runningStyle} testID="sidebar-spawn-provider-running">
          {noBreak(running.line)}
        </Text>
      ) : null}
    </>
  );
}

// 畳んだ状態: 走行中の1行(+全体停止・死活の赤字警告があるときだけその行)。
function CollapsedLines({
  running,
  alertStatus,
  runningStyle,
}: {
  running: NonNullable<SpawnProviderShow["running"]>;
  alertStatus: SpawnProviderShow["status"] | null;
  runningStyle: StyleProp<TextStyle>;
}) {
  return (
    <>
      <Text numberOfLines={4} style={runningStyle} testID="sidebar-spawn-provider-running">
        {noBreak(running.line)}
      </Text>
      {alertStatus ? (
        <Text numberOfLines={2} style={styles.mismatch} testID="sidebar-spawn-provider-status">
          {alertStatus.line}
        </Text>
      ) : null}
    </>
  );
}

function Trigger({
  show,
  status,
  open,
  onPress,
}: {
  show: SpawnProviderShow | null;
  status: SpawnReadStatus;
  open: boolean;
  onPress: () => void;
}) {
  const unreadable = status === "unreadable";
  const line = show?.line ?? (unreadable ? UNREADABLE_LINE : CHECKING_LINE);
  // 通常表示の高さを覚え、確認中・読めないの間も同じ高さを保つ(上の一覧が上下に揺れない)。
  const [readyHeight, setReadyHeight] = useState(0);
  const keepHeight = useCallback(
    (e: LayoutChangeEvent) => {
      if (show) setReadyHeight(e.nativeEvent.layout.height);
    },
    [show],
  );
  const heldStyle = useMemo(
    () => (!show && readyHeight > 0 ? { minHeight: readyHeight } : null),
    [show, readyHeight],
  );
  const pressableStyle = useCallback(
    (pressState: PressableStateCallbackType) => [triggerStyle(pressState), heldStyle],
    [heldStyle],
  );
  const uiLine = show?.ui_line ?? null;
  const reviewLine = show?.review_line ?? null;
  // 畳んだ状態では「走行中」の行だけを常時出し、他の行(起動先・出口レビュー+日時点検・
  // 課金・状態)はタップして開いた時だけ出す(2026-12-17 ui-faaa04d3e2、ユーザー指示)。
  // 走行中が読めないときは従来どおり全部出す(空白にしない)。全体停止・死活の赤字警告
  // (status.alert)は畳んだ時も出す(安全網の死活を畳まない、出口レビュー指摘1への対処)。
  const running = show?.running ?? null;
  const collapsed = !open && running !== null;
  const alertStatus = show?.status?.alert ? show.status : null;
  const mismatched = (running?.mismatch ?? 0) > 0;
  const runningStyle = useMemo(() => [styles.text, mismatched && styles.mismatch], [mismatched]);
  const state = useMemo(() => ({ expanded: open }), [open]);
  const lineStyle = useMemo(() => [styles.text, unreadable && styles.unreadable], [unreadable]);
  const uiStyle = useMemo(() => [styles.text, styles.uiText], []);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={triggerLabel(line, show)}
      accessibilityState={state}
      style={pressableStyle}
      onLayout={keepHeight}
      testID="sidebar-spawn-provider-line"
    >
      {collapsed ? (
        <CollapsedLines running={running} alertStatus={alertStatus} runningStyle={runningStyle} />
      ) : (
        <>
          <Text numberOfLines={4} style={lineStyle}>
            {noBreak(line)}
          </Text>
          {reviewLine ? (
            <Text numberOfLines={3} style={uiStyle}>
              {noBreak(reviewLine)}
            </Text>
          ) : null}
          {uiLine ? (
            <Text numberOfLines={3} style={uiStyle}>
              {noBreak(uiLine)}
            </Text>
          ) : null}
          {show ? <ExtraLines show={show} uiStyle={uiStyle} /> : null}
        </>
      )}
    </Pressable>
  );
}

function Options({
  rows,
  reviewRows,
  reviewBillingRows,
  dailyBillingRows,
  status,
  busy,
  onChoose,
  onChooseReview,
  onChooseBilling,
}: {
  rows: Candidate[];
  reviewRows: ReviewCandidate[];
  reviewBillingRows: BillingCandidate[];
  dailyBillingRows: BillingCandidate[];
  status: SpawnReadStatus;
  busy: boolean;
  onChoose: (row: Candidate) => void;
  onChooseReview: (row: ReviewCandidate) => void;
  onChooseBilling: (target: "review" | "daily", row: BillingCandidate) => void;
}) {
  const chooseMain = useCallback((r: OptionRow) => onChoose(r as Candidate), [onChoose]);
  const chooseReviewBilling = useCallback(
    (r: OptionRow) => onChooseBilling("review", r as BillingCandidate),
    [onChooseBilling],
  );
  const chooseDailyBilling = useCallback(
    (r: OptionRow) => onChooseBilling("daily", r as BillingCandidate),
    [onChooseBilling],
  );
  return (
    <View style={styles.options} testID="sidebar-spawn-provider-options">
      {rows.length === 0 ? (
        <Text style={styles.optionText}>{EMPTY_OPTIONS_TEXT[status]}</Text>
      ) : (
        rows.map((row) => <Option key={row.name} row={row} busy={busy} onChoose={chooseMain} />)
      )}
      {reviewRows.length > 0 ? (
        <>
          <Text style={styles.section} testID="sidebar-spawn-provider-review-heading">
            日時点検(出口レビューはOpus固定)
          </Text>
          {reviewRows.map((row) => (
            <Option
              key={row.name}
              row={row}
              busy={busy}
              onChoose={onChooseReview}
              testIDPrefix="sidebar-spawn-provider-review-option"
            />
          ))}
        </>
      ) : null}
      {reviewBillingRows.length > 0 || dailyBillingRows.length > 0 ? (
        <>
          {reviewBillingRows.length > 0 ? (
            <>
              <Text style={styles.section} testID="sidebar-spawn-provider-review-billing-heading">
                出口レビュー(Batch/サブスク)
              </Text>
              {reviewBillingRows.map((row) => (
                <Option
                  key={row.name}
                  row={row}
                  busy={busy}
                  onChoose={chooseReviewBilling}
                  testIDPrefix="sidebar-spawn-provider-review-billing-option"
                />
              ))}
            </>
          ) : null}
          {dailyBillingRows.length > 0 ? (
            <>
              <Text style={styles.section} testID="sidebar-spawn-provider-daily-billing-heading">
                日時点検(Batch/サブスク)
              </Text>
              {dailyBillingRows.map((row) => (
                <Option
                  key={row.name}
                  row={row}
                  busy={busy}
                  onChoose={chooseDailyBilling}
                  testIDPrefix="sidebar-spawn-provider-daily-billing-option"
                />
              ))}
            </>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const EMPTY_OPTIONS_TEXT: Record<SpawnReadStatus, string> = {
  checking: "候補を確認中",
  unreadable: "候補を読めません",
  ready: "選べる先がありません",
};

function Option({
  row,
  busy,
  onChoose,
  testIDPrefix = "sidebar-spawn-provider-option",
}: {
  row: OptionRow;
  busy: boolean;
  onChoose: (row: OptionRow) => void;
  testIDPrefix?: string;
}) {
  const { current } = row;
  const press = useCallback(() => onChoose(row), [onChoose, row]);
  const state = useMemo(() => ({ selected: current, disabled: busy }), [current, busy]);
  const style = useMemo(() => optionStyle(current), [current]);
  const textStyle = useMemo(() => [styles.optionText, current && styles.current], [current]);
  return (
    <Pressable
      onPress={press}
      disabled={busy}
      accessibilityRole="button"
      accessibilityState={state}
      style={style}
      testID={`${testIDPrefix}-${row.name}`}
    >
      <Text numberOfLines={3} style={textStyle}>
        {row.option_text}
      </Text>
    </Pressable>
  );
}

function Notice({ notice }: { notice: SpawnProviderSet }) {
  const error = notice.tone === "error";
  const style = useMemo(() => [styles.notice, error && styles.noticeError], [error]);
  return (
    <Text numberOfLines={2} style={style} testID="sidebar-spawn-provider-notice">
      {notice.message}
    </Text>
  );
}

function triggerStyle({ hovered }: PressableStateCallbackType & { hovered?: boolean }) {
  return hovered ? [styles.trigger, styles.triggerHovered] : styles.trigger;
}

function optionStyle(current: boolean) {
  return ({ hovered }: PressableStateCallbackType & { hovered?: boolean }) =>
    hovered || current ? [styles.option, styles.optionOn] : styles.option;
}

// The paired Usage row's frame, type and padding (usage/sidebar-item.tsx `trigger`/`emptyText`), so the two
// lines read as one block.
const styles = StyleSheet.create((theme) => ({
  container: {
    width: "100%",
  },
  trigger: {
    width: "100%",
    flexDirection: "column",
    alignItems: "stretch",
    overflow: "hidden",
    minHeight: 28,
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
  },
  triggerHovered: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  text: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  unreadable: {
    textDecorationLine: "underline",
  },
  // 設定と違う先で立っている子スレがある(⚠ と色の両方で示す)。
  mismatch: {
    color: theme.colors.destructive,
  },
  uiText: {
    marginTop: 1,
  },
  options: {
    paddingHorizontal: theme.spacing[2],
    paddingBottom: theme.spacing[1],
    gap: 1,
  },
  // Choices are tapped, so each row is at least 44 tall.
  option: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  optionOn: {
    backgroundColor: theme.colors.surfaceSidebarHover,
  },
  optionText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  section: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontWeight: "600",
    paddingHorizontal: theme.spacing[1],
    paddingTop: theme.spacing[2],
  },
  current: {
    color: theme.colors.foreground,
  },
  notice: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    paddingHorizontal: theme.spacing[2],
  },
  noticeError: {
    color: theme.colors.destructive,
  },
}));
