/**
 * 統合確認箱の画面本体。全画面(サイドバーから)とヘッダボタンのポップオーバーで共用する。
 *
 * v1: 一覧(優先度順)・展開・背景の4段階開示・選択して決定を記録・Paseo承認待ちへの応答。
 * 決定の記録は押した時だけ(自動では何も決めない)。
 * カードごとの会話は 💬 から開く専用ペイン(CardChatPane)に一本化した(旧・カード内の自由記述欄は廃止)。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCachedList, setCachedList, STALE_WRITE_NOTICE } from "./list-cache.js";
import type { ComponentProps, ReactNode } from "react";
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import type { LayoutChangeEvent } from "react-native";
import { ImageLightbox } from "./ImageLightbox.js";
import { CardShot, CardTitle } from "./CardShot.js";
import { clampShot, ShotCarousel } from "./ShotCarousel.js";
import { captionOf, useCardImageComments } from "./use-card-image-comments.js";
import { captionToShow } from "../shared/card-title.js";
import { optionDisabledByAck } from "../shared/option-ack.js";
import type { OptionAckLike } from "../shared/option-ack.js";
import { joinTitleWords } from "../shared/windowb-instructions.js";
import { useItemImageSources } from "./use-item-images.js";
import { useHosts, useRpc, type PluginHostProps } from "@getpaseo/plugin/client";
import type { PluginTheme } from "@getpaseo/plugin";
import {
  KIND_LABEL,
  PRIORITY_LABEL,
  REJECT_CHOICE,
  canRejectItem,
  confirmBoxCountRpc,
  confirmBoxDecideRpc,
  confirmBoxUndoRpc,
  confirmBoxListRpc,
  confirmBoxPermitRpc,
  reportsListRpc,
  cardChatSeenRpc,
  cardChatListRpc,
  judgmentBadgeCount,
  judgmentTabRows,
  walltalkRetiredRpc,
} from "../shared/contract.js";
import { closeReason, createDeferredCloser } from "../shared/deferred-close.js";
import type { CloseKind, DeferredCloser } from "../shared/deferred-close.js";
import {
  confirmBoxTabs,
  isWideLayout,
  judgmentBreakdownLabel,
  tabSelectAction,
} from "../shared/footer-tabs.js";
import {
  LIST_GRID_GAP,
  LIST_GRID_PADDING,
  LIST_MAX_WIDTH,
  listCellWidth,
  listColumns,
} from "../shared/list-grid.js";
import { onBoxChanged, notifyBoxChanged } from "./events.js";
import { PriorityView } from "./PriorityView.js";
import { BugReportsView } from "./BugReportsView.js";
import { ReportViewer } from "./ReportsView.js";
import { findReportByUrl, reportUrlOf } from "../shared/card-report.js";
import {
  HeaderIconBar,
  type HeaderTabId,
  type HeaderToggle,
  type ToggleInfo,
} from "./HeaderIconBar.js";
import { ReportsView } from "./ReportsView.js";
import { NotificationsView } from "./NotificationsView.js";
import { BellIcon, BugIcon, InboxIcon, ListIcon, ReportIcon } from "./Icons.js";
import { ChatDock, PRIORITY_CHAT_AGENT_ID } from "./ChatDock.js";
import { doneLabel } from "../shared/done-label.js";
import { CardChatPane } from "./CardChatPane.js";
import type { PaneColors } from "./CardChatPane.js";
import { openThreadInPane } from "./open-pane-thread.js";
import type { OpenThreadContext } from "./open-pane-thread.js";
import { resolveOpenThreadId } from "./thread-target.js";
import { useCoordinatorTargets } from "./useCoordinatorTargets.js";
import { isUsableAgentId, shouldSwitchPaneOnCardPress } from "../shared/card-pane.js";
import { paneAction } from "../shared/pane-action.js";
import { useCardPaneRoute } from "./useCardPaneRoute.js";
import { useConfirmBoxPane } from "./useConfirmBoxPane.js";
import { QuestionAnswer } from "./QuestionAnswer.js";
import { UfcBar, UiFinalCheckCard } from "./UiFinalCheckCard.js";
import { useUfcFlow } from "./useUfcFlow.js";
import { nextOpen } from "../shared/ufc-flow.js";
import { isUiFinalCheck } from "../shared/ui-final-check.js";
import {
  LIST_PAGE_SIZE,
  hasMoreItems,
  limitToInclude,
  nextLimit,
  pagedSlice,
  resetLimit,
} from "../shared/list-page.js";
import {
  UI_SCOPES,
  UI_SCOPE_LABELS,
  filterByScope,
  loadStoredUiScope,
  saveStoredUiScope,
  scopeCounts,
} from "../shared/ui-scope.js";
import type { UiScope } from "../shared/ui-scope.js";
import type { QuestionAnswerColors } from "./QuestionAnswer.js";
import type {
  ConfirmBoxDepth,
  ConfirmBoxItem,
  ConfirmBoxListOutput,
  ConfirmBoxPriority,
  ReportRowView,
} from "../shared/contract.js";

/** 確認箱の一覧は優先度順に上位5件から出し、「次の5件を見る」で全件に届く。 */
const PAGE_SIZE = LIST_PAGE_SIZE;
const REFRESH_MS = 30_000;
/** 押した直後、「受け取りました」を見せてからカードを一覧から畳むまでの最短時間。
 *  サーバーの返事や次の一覧取得(最大30秒)は待たない(2026-11-09 ユーザー指示
 *  「せめて判断を受け取りましたは表示して。ボタン押せたかもわからん」)。 */
const ACK_VISIBLE_MS = 450;

/** 押した直後の「受け取りました」の状態。sending=送信中 / ok=受け取った / failed=送れなかった。 */
interface AckState extends OptionAckLike {
  label: string;
}

/** 受け取り表示の文言。失敗だけは残して押し直させる(黙って消えない)。 */
function ackText(ack: AckState): string {
  if (ack.status === "failed") return `送れませんでした・もう一度(${ack.label})`;
  if (ack.status === "sending") return `受け取りました…(${ack.label})`;
  return `受け取りました(${ack.label})`;
}

/** 一覧の取得に失敗したときの最初の待ち。30秒待つと、その間ずっと画面が古いままになる。失敗が続くと倍々で30秒まで伸ばす。 */
const RETRY_MS = 5_000;

// oxlint-disable-next-line eslint/complexity
export function ConfirmBoxView({
  theme,
  openAgent,
  containerWidth,
  mode = "box",
  layout,
  openScreen,
  initialTab,
  onOpenPriority,
  hostId,
}: Pick<PluginHostProps, "theme"> & {
  /** 前回表示(一覧の写し)をサーバーごとに分けるための、今のホストのID。 */
  hostId?: string;
  /**
   * 渡されたら、「優先順位」のタブを選んだときに箱の中で切り替えず、これを呼ぶ(ポップオーバー用:
   * 優先順位はワークスペースのパネルとして出す。`PriorityPanel.tsx`)。
   */
  onOpenPriority?: () => void;
  /** 渡されたら最上部に5画面のアイコン列+更新ボタンを出す(全画面のとき。ポップオーバーは渡さない)。 */
  openScreen?: (input: { screenId: string; params?: Record<string, string> }) => void;
  /** 確認箱そのもの(`box`)を開いたときの最初のタブ。 */
  initialTab?: "bugs" | "notify" | "reports" | "priority";
  /** ホストの `layout`。省略時(ポップオーバー)は幅・高さだけで判定する。 */
  layout?: PluginHostProps["layout"];
  /**
   * スレを開く関数(ホストの `navigation.openAgent`。`placement: "right"` で右カラム)。
   * 全画面・「ユーザー判断」の画面では渡され、ポップオーバーでは渡されない(=「スレを開く」を出さない)。
   */
  openAgent?: (input: { agentId: string; placement?: "right" }) => Promise<void>;
  /** 描画先の箱の幅。省略時は窓幅。ポップオーバーは窓が広くても箱が狭いので実測値を渡す。 */
  containerWidth?: number;
  /**
   * 開き方。`box`=確認箱そのもの(下部バー:「バグ報告」等から開く。中は バグ報告・通知・優先順位 の3枚)、
   * `items`=下部バーの「ユーザー判断」から開いた画面(そのタブだけ)。
   * `priority`=優先順位のタブだけを開いた画面(優先順位のタブだけ)。
   */
  mode?: BoxTabMode;
}) {
  const list = useRpc(confirmBoxListRpc);
  const decide = useRpc(confirmBoxDecideRpc);
  const undo = useRpc(confirmBoxUndoRpc);
  const permit = useRpc(confirmBoxPermitRpc);
  const [data, setData] = useState<ConfirmBoxListOutput | null>(() => getCachedList(hostId));
  // 前回表示を出している間は false。取り直しが1度成功するまで、決定・完了・回答の書き込みを止める
  // (古いカードに答えると、もう済んだ件へ書いてしまう)。前回表示が無ければ最初から true。
  const freshRef = useRef(getCachedList(hostId) === null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [depth, setDepth] = useState<ConfirmBoxDepth>("list");
  const [notice, setNotice] = useState<string>("");
  // 押した直後の「受け取りました」。サーバーの返事を待たずに出す。
  const [acks, setAcks] = useState<Record<string, AckState>>({});
  // 受け取った直後に一覧から畳む id。次の一覧取得(最大30秒後)を待たずに消す。
  const [fadedOut, setFadedOut] = useState<string[]>([]);
  // 二重押しの抑止。state の反映を待たずに弾くので ref で持つ。
  const ackedRef = useRef<Set<string>>(new Set());
  const counts = useBadgeCounts();
  // 画面に出す項目。受け取り済みで畳んだものは除く(サーバーの一覧が追いつくまで)。
  const items = useMemo(
    // 決定済み(approved)は畳み印で隠さない(「決定済みも表示」で並べる。畳み印は決定直後のつなぎだけ)。
    () => (data?.items ?? []).filter((v) => v.state === "approved" || !fadedOut.includes(v.id)),
    [data, fadedOut],
  );
  const [prio, setPrio] = useState<string>("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [sortNew, setSortNew] = useState(false);
  // UI変更 / それ以外 / 全て。選ぶと端末に覚えておく(開き直しても同じ切替で始まる)。
  const [uiScope, setUiScope] = useState<UiScope>(() => loadStoredUiScope(scopeStorage()));
  const chooseScope = useCallback((next: UiScope) => {
    setUiScope(next);
    saveStoredUiScope(scopeStorage(), next);
  }, []);
  const [showDone, setShowDone] = useState(false);
  // 判断印(`judgment: true`)の無い旧形式(選択肢つき)は既定では出さない。押した時だけ並べる。
  const [legacyOff, setLegacyOff] = useState(true);
  // 一覧の表示数。絞り込み・並び順が変わったら先頭へ戻す。
  const [listLimit, setListLimit] = useState(resetLimit);
  useEffect(() => {
    setListLimit(resetLimit());
  }, [prio, sortNew, showDone, legacyOff, uiScope]);

  const lastOpen = useRef<number | null>(null);
  const reload = useCallback(async () => {
    try {
      const next = await list({});
      setCachedList(next, hostId);
      freshRef.current = true;
      setData(next);
      setError(null);
      // 一覧とバッジは別の取得なので、30秒の周期次第で数がずれて見える(2026-10-26 20対18の報告)。
      // 一覧の未決数が前回から変わったら、バッジ側も同時に取り直して揃える。
      const open = judgmentBadgeCount(next.items);
      if (lastOpen.current !== null && lastOpen.current !== open) notifyBoxChanged();
      lastOpen.current = open;
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // 取り直せていない間の表示は前回のもの。失敗の文と並べて出すので、古い表示だと分かるようにする。
      setError(freshRef.current ? msg : `${msg}(いま出ているのは前回の表示です)`);
      return false;
    }
  }, [list, hostId]);

  // 失敗したら短く待って試し直す(30秒待つと、その間ずっと画面が古いまま=新しいカードが出ない)。
  // ただし落ちているサーバを撃ち続けないよう、失敗が続くほど間隔を伸ばす(5→10→20→30秒で頭打ち)。
  // 成功したら従来どおり30秒。アンマウント時はタイマーを止める。
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const tick = async () => {
      const ok = await reload();
      if (!alive) return;
      failures = ok ? 0 : failures + 1;
      const wait = ok ? REFRESH_MS : Math.min(RETRY_MS * 2 ** (failures - 1), REFRESH_MS);
      timer = setTimeout(() => void tick(), wait);
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [reload]);

  // 一覧から居なくなった項目の「受け取りました」と畳み印を捨てる(同じ id が再投函されたとき残らないように)。
  useEffect(() => {
    if (!data) return;
    const ids = new Set(data.items.map((v) => v.id));
    // 決定済み(approved)になった項目の「受け取りました」も捨てる。決定済みのカードは一覧に残る作りなので、
    // ここで捨てないと押した印(ack)が残り続け、同じカードの「↩ 戻す」が押せないままになる
    // (2026-11-21 ユーザー指摘「確認箱押し間違えた…決定済み表示から戻せるようにしてって言ったけどなおってない」)。
    const decided = new Set(data.items.filter((v) => v.state === "approved").map((v) => v.id));
    setFadedOut((cur) => (cur.some((id) => !ids.has(id)) ? cur.filter((id) => ids.has(id)) : cur));
    setAcks((cur) => {
      const gone = Object.keys(cur).filter((id) => !ids.has(id) || decided.has(id));
      if (gone.length === 0) return cur;
      const next = { ...cur };
      for (const id of gone) {
        delete next[id];
        ackedRef.current.delete(id);
      }
      return next;
    });
  }, [data]);

  // カードのチャット送信などで箱が変わったら一覧も取り直す(返事待ち・返事の印をすぐ反映する)。
  useEffect(() => onBoxChanged(() => void reload()), [reload]);

  // 手動の更新。取れた時だけバッジ(件数)も取り直す(カードとバッジが同じ時点になる)
  const manualReload = useCallback(async () => {
    const ok = await reload();
    if (ok) notifyBoxChanged();
    return ok;
  }, [reload]);

  const c = theme.colors;
  // 開くスレの一覧を引く先のホスト(直接開いた画面は navigation を受け取らないので自前で探す)。
  const hosts = useHosts();
  // タッチ幅(iPhone等)ではタップ領域を44pt以上・間隔8pxに広げる。PC幅は従来の大きさ。
  const windowSize = useWindowDimensions();
  // 幅の判定は「描画されている箱」基準。ポップオーバーは窓が広くても箱は最大420pxなので、
  // 窓幅で判定すると一覧とチャットペインが同じ狭い箱に横並びで押し込まれる。
  const width = layoutWidth(containerWidth, windowSize.width);
  const touch = width < 600;
  // 「ユーザー判断」は下部バーへ出した。「子スレ完了」は 2026-10-26 に撤去したので、確認箱の中は
  // PC も iPhone も3枚(バグ報告・通知・優先順位)。下部バーから開いた画面はそのタブだけ。
  // 幅の判定は一覧とチャットの並べ方にだけ使う(PC幅なら横並び、狭い幅は全画面で重ねる)。
  const wide = isBoxWide(containerWidth, windowSize, layout);
  const compact = !wide;
  // 判断一覧の幅。PC幅ではカードを複数列に並べる(右ペインが開いて一覧が狭くなったら列も減らす)。
  // 測るのは**カードを並べる入れ物**の幅なので、左右の余白もスクロールバーの幅も既に引かれている。
  // 端数は切り捨てる(切り上げると3枚目が次の行へ落ちる)。
  const [listWidth, setListWidth] = useState(0);
  const onListLayout = useCallback(
    (e: LayoutChangeEvent) => setListWidth(Math.floor(e.nativeEvent.layout.width)),
    [],
  );
  const listCols = listColumns(listWidth, wide);
  const cellWidth = listCellWidth(listWidth, listCols);
  // lint(jsx-no-new-object-as-prop)対策: 1枚ぶんの幅は幅が変わったときだけ作り直す。
  // 「UIの最終チェック」は入力欄を含むので、複数列でも1行を使い切る(幅133pxでは長文が読めない)。
  const ufcCellStyle = useMemo(() => ({ width: "100%" as const }), []);
  const cellStyle = useMemo(
    () => (cellWidth === undefined ? undefined : { width: cellWidth }),
    [cellWidth],
  );
  const { shownTab, tabs, selectTab } = useBoxTabs(mode, initialTab, onOpenPriority);
  // カードチャットは画面を問わずこのペインに一本化した(旧・自由記述欄は廃止=2026-10-22ユーザー決定)。
  // 例外: UIの最終チェックのカードだけは、ユーザー指示(2026-11-04「そのまま投函元とチャットできるように」)で
  // カード内に CardChat を出す(UiFinalCheckCard)。
  // ヘッダのポップオーバーも幅<720なので、ペインは全画面スライドとして重なる。
  // ペインの相手は2種: カードの投函元スレ(💬)と、優先順位の行の担当スレ(行タップ)。
  // どちらも同じペイン・同じURL面(`?card=` / `?thread=`)を使う(2026-10-23 ユーザー指示)。
  const { pane, open: openPane, close: closePane, fold: foldPane } = useCardPaneRoute(true);
  const {
    paneCardId,
    paneThreadId,
    paneItem,
    paneThreadTitle,
    threadNotice,
    openCard: openPaneFor,
    openThread,
  } = useConfirmBoxPane({ items, pane, openPane });
  const openCard = useCallback(
    (item: ConfirmBoxItem) => {
      setDepth("chat");
      openPaneFor(item);
    },
    [openPaneFor],
  );
  const s = useMemo(() => {
    const tap = touch ? { minHeight: 44, justifyContent: "center" as const } : {};
    return {
      root: { flex: 1, backgroundColor: c.surface0 },
      // カードの背景押下で開く報告の全文。右ペインと同じく、狭い幅では全画面で重ねる。
      reportOverlay: {
        position: "absolute" as const,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: c.surface0,
        zIndex: 10,
      },
      flex: { flex: 1 },
      splitRow: { flex: 1, flexDirection: "row" as const },
      body: { padding: LIST_GRID_PADDING, gap: 8 },
      // カードの見た目(枠)。1枚の幅は親の入れ物(style={cellStyle})が決め、ここはその幅いっぱいに広がって
      // 背景と枠だけを付ける(列の幅は揃う)。右ペインに出ているカードの強調もこの枠で行う。
      cell: {
        backgroundColor: c.surface1,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 8,
      },
      // 右ペインに出ているカードの軽い強調(枠線をアクセント色に)。
      cellActive: {
        backgroundColor: c.surface1,
        borderColor: c.accent,
        borderWidth: 2,
        borderRadius: 8,
      },
      // カードの中身。枠の太さが変わっても中身の位置が動かないよう、強調時の枠の増分を padding で吸収する。
      card: { padding: 10, gap: 6 },
      cardActive: { padding: 9, gap: 6 },
      subject: {
        color: c.foreground,
        fontSize: 15,
        fontWeight: "600" as const,
      },
      muted: { color: c.foregroundMuted, fontSize: 12 },
      // 保存済みの注記。薄い灰色だと背景に埋もれるので本文色で出す。
      savedNote: { color: c.foreground, fontSize: 13, fontWeight: "600" },
      text: { color: c.foreground, fontSize: 13 },
      badge: { color: c.accent, fontSize: 11 },
      // 返事の目印。UIの最終チェックカードの状態チップ(UiFinalCheckCard)と同じ見た目に揃える。
      // 返事の札は題名と同じ行の右端に置く(1行を食わない。2026-11-08 指摘)。
      titleRow: {
        flexDirection: "row" as const,
        alignItems: "flex-start" as const,
        justifyContent: "space-between" as const,
        gap: 8,
      },
      titleCell: { flex: 1, minWidth: 0 },
      replyChip: {
        color: c.accent,
        // 枠線で「札」に見せる。背景なしの文字だけだと左の余白ぶん上の行より右へずれて見える。
        borderWidth: 1,
        borderColor: c.accent,
        fontSize: 11,
        fontWeight: "600" as const,
        borderRadius: 10,
        paddingHorizontal: 8,
        paddingVertical: 1,
        flexShrink: 0,
        overflow: "hidden" as const,
      },
      replyChipUnread: {
        color: c.accentForeground,
        backgroundColor: c.accent,
        fontSize: 11,
        fontWeight: "600" as const,
        borderRadius: 10,
        paddingHorizontal: 8,
        paddingVertical: 1,
        flexShrink: 0,
        overflow: "hidden" as const,
      },
      link: {
        color: c.accent,
        fontSize: 13,
        textDecorationLine: "underline" as const,
      },
      row: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        gap: touch ? 8 : 6,
      },
      plainBlock: { gap: 6 },
      // 選択肢の説明行そのものを押せるようにする(2026-11-10 指摘「カードのCが押せない」)。
      // 記号チップだけが的だと、読んでいる行を押して無反応になる。ふだんの見た目は今までと同じ
      // (押下中に敷く背景のための余白は、同じぶんの負のマージンで相殺する)。
      plainRow: {
        borderRadius: 6,
        paddingVertical: 2,
        paddingHorizontal: 4,
        marginVertical: -2,
        marginHorizontal: -4,
      },
      plainRowPressed: { backgroundColor: c.surface2 },
      // 添付画像は1枚ずつ縦に大きく出す(2026-11-06 ユーザー指示「UI確認は1画像1カード」)。
      // 96px の小さなサムネイルでは、暗い画面のスクショが黒い四角に見えて中身が分からない、という指摘への対応。
      imageRow: {
        flexDirection: "column" as const,
        gap: 8,
      },
      imageItem: { gap: 4 },
      imageThumb: {
        width: "100%" as const,
        height: 320,
        borderRadius: 8,
      },
      plainSymbol: { color: c.accent, fontWeight: "700" as const },
      reporter: {
        color: c.foreground,
        fontSize: 13,
        fontWeight: "600" as const,
      },
      // サブ操作(背景・💬・元スレ)は小さめ。最下行は必ず1行に収める。
      // ただし完了・却下は押す操作なので、指で押せる高さを確保する(2026-11-07 指摘「リンクが小さい」)。
      // 指で押せる高さを確保する(実測 34px では小さい。2026-11-07 指摘)。行の高さは 40px までに抑える。
      footBtn: {
        paddingVertical: 8,
        paddingHorizontal: 6,
        minHeight: 40,
        justifyContent: "center" as const,
      },
      footBtnOff: { paddingVertical: 4, paddingHorizontal: 4, opacity: 0.45 },
      // 押せない間の見た目。押した直後の「受け取りました」の間だけ薄くする(押せたか分からない、を防ぐ)。
      off: { opacity: 0.45 },
      created: {
        color: c.foregroundMuted,
        fontSize: 12,
        marginLeft: "auto" as const,
        flexShrink: 0,
      },
      // 押す操作なので文字も読める大きさにする(2026-11-07 指摘「リンクの文字が小さい」)。
      footText: { color: c.accent, fontSize: 14 },
      footRow: {
        flexDirection: "row" as const,
        flexWrap: "nowrap" as const,
        alignItems: "center" as const,
        justifyContent: "flex-start" as const,
        gap: 4,
        // ボタンの左右の余白(6px)ぶん、文字が本文より内側に入る。本文の左端に揃える。
        marginLeft: -6,
      },
      filterLine: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        backgroundColor: c.surface1,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 12,
        ...tap,
      },
      bottomBar: {
        flexGrow: 0,
        flexShrink: 0,
        borderTopWidth: 1,
        borderTopColor: c.border,
        backgroundColor: c.surface1,
        // iPhoneのホームバー分(web: env(safe-area-inset-bottom))
        paddingBottom: "env(safe-area-inset-bottom)" as unknown as number,
      },
      tabStrip: { flexGrow: 1 },
      // 5枚を等分する。iPhone幅390pxなら1枚78px、最小56pxを割る幅では横スクロールへ落ちる。
      tabBtn: {
        flex: 1,
        minWidth: 56,
        minHeight: 56,
        paddingHorizontal: 4,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      // アイコンと**同じ大きさ**の箱。バッジはこの箱の右上角を基準に absolute で置く(はみ出しは許容)。
      tabIcon: {
        width: 24,
        height: 24,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      badgeDot: {
        position: "absolute" as const,
        top: -7,
        right: -9,
        minWidth: 18,
        height: 18,
        borderRadius: 9,
        paddingHorizontal: 4,
        backgroundColor: c.accent,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      badgeText: {
        color: c.accentForeground,
        fontSize: 10,
        fontWeight: "700" as const,
      },
      btn: {
        backgroundColor: c.surface2,
        borderRadius: 6,
        paddingVertical: touch ? 10 : 6,
        paddingHorizontal: touch ? 14 : 10,
        ...tap,
      },
      btnRec: {
        backgroundColor: c.accent,
        borderRadius: 6,
        paddingVertical: touch ? 10 : 6,
        paddingHorizontal: touch ? 14 : 10,
        ...tap,
      },
      // 「却下(出し直して)」。「完了」と見分けがつくよう、警告色の枠と太字にし、横に間隔を空ける(押し間違い防止)。
      btnReject: {
        backgroundColor: c.surface2,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: c.statusWarning,
        paddingVertical: touch ? 10 : 6,
        paddingHorizontal: touch ? 14 : 10,
        marginLeft: touch ? 12 : 8,
        ...tap,
      },
      btnRejectText: { color: c.statusWarning, fontSize: 13, fontWeight: "700" as const },
      btnText: { color: c.foreground, fontSize: 13 },
      btnRecText: { color: c.accentForeground, fontSize: 13 },
      // 記号だけのチップ(選択肢 a/b/c)は小型で押しにくい(実測 35×44)。タッチ幅では 44×44 以上にする。
      // permit の文言ボタン(許可/拒否)には当てない(文言で幅が足りている)。
      optionChip: {
        minWidth: touch ? 44 : 0,
        minHeight: touch ? 44 : 0,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
      warn: { color: c.statusWarning, fontSize: 12 },
      // 押した直後の「受け取りました」。押せたことが一目で分かるよう、本文より目立たせる。
      ack: { color: c.accent, fontSize: 13, fontWeight: "600" as const },
      ackFail: { color: c.statusWarning, fontSize: 13, fontWeight: "600" as const },
      rejectBox: {
        borderColor: c.statusWarning,
        borderWidth: 1,
        borderRadius: 8,
        padding: 8,
        gap: 8,
      },
      rejectInput: {
        color: c.foreground,
        fontSize: 16, // iOS は 16px 未満の入力欄でフォーカス時に拡大する
        minHeight: 72,
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 6,
        padding: 8,
        textAlignVertical: "top" as const,
      },
      // 判断一覧の入れ物。幅は onLayout で測る(左右の余白は body の padding が持つ)。
      // 1列のときもカード同士のすき間を gap で入れる(従来の body の gap は外の兄弟にしか効かない)。
      listBox: { gap: LIST_GRID_GAP },
      // 判断一覧タブ全体(絞り込み行・件数行・カード)の列。PC幅でも1列で、広い画面では
      // 幅に上限を付けて中央に寄せる(狭い幅は上限に届かず全幅。body の gap と揃える)。
      listColumn: {
        gap: 8,
        width: "100%" as const,
        maxWidth: LIST_MAX_WIDTH,
        alignSelf: "center" as const,
      },
      // 判断一覧の並べ(PC幅は複数列。1枚ごとの幅は listCellWidth で決める)。
      grid: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        alignItems: "flex-start" as const,
        gap: LIST_GRID_GAP,
      },
    };
  }, [c, touch]);

  const toggle = useCallback((id: string) => {
    setOpenId((cur) => (cur === id ? null : id));
    setDepth("expanded");
  }, []);
  const openBackground = useCallback(() => setDepth("background"), []);
  // カードの背景(本文の余白)を押したときに開く報告。投函時に渡された公開URLで「報告」タブの
  // 1行を引き、その全文(本文・画像・報告元)を重ねて出す(2026-11-08 ユーザー原文
  // 「確認箱の背景押したらこの報告をひらけばいいのでは？」)。
  const reportsList = useRpc(reportsListRpc);
  const [reportRow, setReportRow] = useState<ReportRowView | null>(null);
  // 一覧から行を引けなかったときの逃げ道。押下から非同期を挟んで window.open すると
  // iPhone では黙って止められることがあるので、外部で開くのは「利用者のもう一度の押下」から行う。
  const [reportFallbackUrl, setReportFallbackUrl] = useState<string | null>(null);
  const openCardReport = useCallback(
    (item: ConfirmBoxItem) => {
      const url = reportUrlOf(item);
      if (!url) return;
      setReportRow(null);
      setReportFallbackUrl(null);
      void (async () => {
        try {
          const res = await reportsList({});
          const row = findReportByUrl(res.reports, url);
          if (row) {
            setReportRow(row);
            return;
          }
        } catch {
          /* 報告一覧が取れなくても、外部で開く手は残す */
        }
        setReportFallbackUrl(url);
      })();
    },
    [reportsList],
  );
  const closeCardReport = useCallback(() => {
    setReportRow(null);
    setReportFallbackUrl(null);
  }, []);
  const openFallbackUrl = useCallback(() => {
    if (!reportFallbackUrl) return;
    const url = reportFallbackUrl;
    setReportFallbackUrl(null);
    void Linking.openURL(url).catch(() => setNotice("報告を開けませんでした"));
  }, [reportFallbackUrl]);
  /** 押して開いた報告の重ね表示。行が引けなかったときは、外部で開くボタンを出す。 */
  const cardReportOverlay = () => {
    if (reportRow) {
      return (
        <ScrollView
          style={s.reportOverlay}
          contentContainerStyle={s.body}
          testID="card-report-viewer"
        >
          <ReportViewer report={reportRow} theme={theme} onBack={closeCardReport} />
        </ScrollView>
      );
    }
    if (!reportFallbackUrl) return null;
    // 外部で開くのは押下から直接呼ぶ(非同期の後の window.open は iPhone で止められる)
    return (
      <View style={s.reportOverlay} testID="card-report-fallback">
        <View style={s.body}>
          <Text style={s.muted}>この報告は一覧から開けませんでした。</Text>
          <Pressable
            style={s.btn}
            accessibilityRole="button"
            testID="card-report-fallback-open"
            onPress={openFallbackUrl}
          >
            <Text style={s.btnText}>別のページで開く</Text>
          </Pressable>
          <Pressable
            style={s.btn}
            accessibilityRole="button"
            testID="card-report-fallback-back"
            onPress={closeCardReport}
          >
            <Text style={s.btnText}>← 戻る</Text>
          </Pressable>
        </View>
      </View>
    );
  };
  /**
   * 「受け取りました」を最低 ACK_VISIBLE_MS 見せてから、一覧から畳む。
   * サーバーの一覧を取り直す(=重い)のを待たずに消すので、押した手応えがすぐ返る。
   */
  const fadeOut = useCallback((id: string) => {
    setTimeout(() => {
      setFadedOut((cur) => (cur.includes(id) ? cur : [...cur, id]));
    }, ACK_VISIBLE_MS);
  }, []);

  // 決定済みカードを未決定へ戻す(「戻す」。誤押し防止の確かめはカード側で済んでいる)。
  const undoDecision = useCallback(
    async (item: ConfirmBoxItem) => {
      if (!item.key) return;
      try {
        const r = await undo({ key: item.key });
        setNotice(r.message);
        if (r.ok === false) return;
        // 決めたときに立てた畳み印・受け取り表示・二重押し抑止を外し、選び直せるようにする
        ackedRef.current.delete(item.id);
        setFadedOut((cur) => cur.filter((id) => id !== item.id));
        setAcks((cur) => {
          if (!(item.id in cur)) return cur;
          const next = { ...cur };
          delete next[item.id];
          return next;
        });
      } catch (e) {
        setNotice(`戻せませんでした(${e instanceof Error ? e.message : String(e)})`);
        return;
      }
      void reload();
      notifyBoxChanged();
    },
    [undo, reload],
  );

  const choose = useCallback(
    async (item: ConfirmBoxItem, optionId: string) => {
      if (!freshRef.current) {
        setNotice(STALE_WRITE_NOTICE);
        return;
      }
      // 押せた瞬間に無効化する(state の反映を待たずに弾く)。
      if (ackedRef.current.has(item.id)) return;
      ackedRef.current.add(item.id);
      const label = item.options.find((o) => o.id === optionId)?.label ?? optionId;
      setAcks((cur) => ({ ...cur, [item.id]: { label, status: "sending" } }));
      try {
        let r: { message: string } & { ok?: boolean };
        if (item.kind === "permit" && item.agentId) {
          const requestId = item.id.split(":").slice(2).join(":");
          r = await permit({
            agentId: item.agentId,
            requestId,
            actionId: optionId,
          });
        } else if (item.key) {
          r = await decide({
            key: item.key,
            chosen: optionId,
            recommended: item.recommended,
            depth,
            reason: "",
            source: "paseo-plugin",
          });
        } else {
          throw new Error("この項目は決定を記録できません(key なし)");
        }
        if (r.ok === false) throw new Error(r.message);
        setAcks((cur) => ({ ...cur, [item.id]: { label, status: "ok" } }));
        setNotice(r.message);
        fadeOut(item.id);
      } catch (e) {
        ackedRef.current.delete(item.id);
        const msg = e instanceof Error ? e.message : String(e);
        setAcks((cur) => ({ ...cur, [item.id]: { label, status: "failed" } }));
        setNotice(`送れませんでした。もう一度押してください(${msg})`);
        return; // 一覧は取り直さない(押し直せる状態のまま)
      }
      void reload();
      notifyBoxChanged();
    },
    [decide, permit, depth, fadeOut, reload],
  );

  /**
   * 完了/却下を台帳へ書く(コメントは要らない。理由文は決まった文)。猶予が切れたときに呼ばれる。
   * 失敗したら通知に出し、カードは一覧に残る(猶予中は「元に戻す」行に置き換えているだけ)。
   */
  const commitClose = useCallback(
    async (item: ConfirmBoxItem, kind: CloseKind): Promise<void> => {
      if (!item.key) {
        setNotice("この項目は閉じられません(key なし)");
        return;
      }
      // 押した瞬間に「受け取りました」を出す(完了・却下も他のボタンと同じ扱い)。
      // 二重押しは ackedRef で弾く(猶予が切れる前に2回目が走ると二重に書いてしまう)。
      const what = kind === "reject" ? "却下" : "完了";
      if (!freshRef.current) {
        setNotice(STALE_WRITE_NOTICE);
        return;
      }
      if (ackedRef.current.has(item.id)) return;
      ackedRef.current.add(item.id);
      setAcks((cur) => ({ ...cur, [item.id]: { label: what, status: "sending" } }));
      try {
        const r = await decide({
          key: item.key,
          chosen: kind === "reject" ? REJECT_CHOICE : null,
          recommended: kind === "reject" ? null : item.recommended,
          depth,
          reason: closeReason(kind, isUiFinalCheck(item)),
          source: "paseo-plugin",
        });
        if (r.ok === false) throw new Error(r.message);
        setAcks((cur) => ({ ...cur, [item.id]: { label: what, status: "ok" } }));
        setNotice(r.message);
        fadeOut(item.id);
      } catch (e) {
        // 失敗したら世に出さず、カードを一覧に残す(「完了にしました」の行きっぱなしを作らない)。
        // 押し直せるよう、二重押しの印は外す(表示は「送れませんでした・もう一度」のまま)。
        ackedRef.current.delete(item.id);
        setAcks((cur) => ({ ...cur, [item.id]: { label: what, status: "failed" } }));
        setNotice(
          `送れませんでした。もう一度押してください(${e instanceof Error ? e.message : String(e)})`,
        );
        return;
      }
      void reload();
      notifyBoxChanged();
    },
    [decide, depth, fadeOut, reload],
  );
  const commitRef = useRef(commitClose);
  commitRef.current = commitClose;
  // 押してもすぐには書かず、数秒は「元に戻す」を出す(誤タップ対策)。画面を離れるときは待たずに書く。
  const [closing, setClosing] = useState<string[]>([]);
  const closingInfo = useRef(new Map<string, { subject: string; kind: CloseKind }>());
  const closerRef = useRef<DeferredCloser<{ item: ConfirmBoxItem; kind: CloseKind }> | null>(null);
  if (closerRef.current === null) {
    closerRef.current = createDeferredCloser(
      (_id, p) => void commitRef.current(p.item, p.kind),
      () => setClosing(closerRef.current?.ids() ?? []),
    );
  }
  const closer = closerRef.current;
  useEffect(() => () => closer.flushAll(), [closer]);
  const startClose = useCallback(
    (item: ConfirmBoxItem, kind: CloseKind) => {
      closingInfo.current.set(item.id, { subject: item.subject, kind });
      closer.schedule(item.id, { item, kind });
    },
    [closer],
  );
  const undoClose = useCallback((id: string) => void closer.undo(id), [closer]);
  const reject = useCallback((item: ConfirmBoxItem) => startClose(item, "reject"), [startClose]);
  const complete = useCallback((item: ConfirmBoxItem) => startClose(item, "done"), [startClose]);

  /** 質問への回答。押された選択肢/自由記述を `answers` として送る。 */
  const answer = useCallback(
    async (item: ConfirmBoxItem, answers: Record<string, string>) => {
      if (item.kind !== "permit" || !item.agentId) {
        setNotice("この項目は回答を送れません");
        return;
      }
      if (!freshRef.current) {
        setNotice(STALE_WRITE_NOTICE);
        return;
      }
      if (ackedRef.current.has(item.id)) return;
      ackedRef.current.add(item.id);
      setAcks((cur) => ({ ...cur, [item.id]: { label: "回答", status: "sending" } }));
      try {
        const r = await permit({
          agentId: item.agentId,
          requestId: item.id.split(":").slice(2).join(":"),
          actionId: null,
          answers,
        });
        if (r.ok === false) throw new Error(r.message);
        setAcks((cur) => ({ ...cur, [item.id]: { label: "回答", status: "ok" } }));
        setNotice(r.message);
        fadeOut(item.id);
      } catch (e) {
        ackedRef.current.delete(item.id);
        setAcks((cur) => ({ ...cur, [item.id]: { label: "回答", status: "failed" } }));
        setNotice(
          `送れませんでした。もう一度送ってください(${e instanceof Error ? e.message : String(e)})`,
        );
        return;
      }
      void reload();
      notifyBoxChanged();
    },
    [permit, fadeOut, reload],
  );

  // 判断タブは判断印のある項目と Paseo 承認待ちだけ。通知・バグ報告・完了報告は専用タブにだけ出す。
  // 印の無い旧形式(選択肢つき)は「印なし(旧形式)」を押した時だけ加える。
  const baseRows = useMemo(
    () =>
      judgmentTabRows(items, {
        showDone,
        prio: prio === "all" ? null : (prio as ConfirmBoxPriority),
        newestFirst: sortNew,
        legacy: !legacyOff,
      }),
    [items, showDone, prio, sortNew, legacyOff],
  );
  // 上部の「UI変更 / それ以外 / 全て」。件数は他の絞り込み後の行で数える(押したときの件数と一致させる)。
  const scopeNumbers = useMemo(() => scopeCounts(baseRows), [baseRows]);
  const visible = useMemo(() => filterByScope(baseRows, uiScope), [baseRows, uiScope]);
  // 画面に出すのは上位 listLimit 件だけ。件数表示・バッジは全件数のまま。
  const pagedVisible = useMemo(() => pagedSlice(visible, listLimit), [visible, listLimit]);
  const hasMore = hasMoreItems(visible.length, listLimit);
  const showMore = useCallback(
    () => setListLimit((n) => nextLimit(visible.length, n)),
    [visible.length],
  );
  // 判断タブのバッジは**いま一覧に出ているカード数**。別の RPC の数を出すと、絞り込み・返事待ち・
  // ノート化前の行の差で「バッジ1・一覧4」になる(2026-11-21 ユーザー指摘)。データ取得前だけ RPC の数。
  const shownCounts = useMemo(
    () =>
      data === null || data === undefined
        ? counts
        : ({ ...counts, items: visible.length } as Partial<Record<TabId, number>>),
    [counts, data, visible.length],
  );

  // 「UIの最終チェック」を順に片付ける状態(見ているカード・返事待ち・未読の印)。
  // **一覧そのもの**(ufcAllIds)は絞り込みで隠れても消さずに flow へ渡す。絞り込み後の一覧だけを渡すと、
  // 隠れた瞬間に reconcile が「消えた」と見なして見ているカードが別へ跳ぶ(2026-11-05 出口レビュー2巡目 指摘6)。
  // 一方で「次へ」と件数行は**画面に出ているカード**(ufcIds)で絞る: 全件で作ると、絞り込みで隠れた
  // カードを current に選べてしまい、押しても何も開かない(1巡目 指摘5)。
  // 完了を押して「元に戻す」猶予中のカードは、もう片付いたものとして数えない(次のカードへ進める)。
  const ufcAllIds = useMemo(
    () =>
      items
        .filter(
          (v) =>
            isUiFinalCheck(v) &&
            v.kind === "box" &&
            v.state !== "approved" &&
            !closing.includes(v.id),
        )
        .map((v) => v.id),
    [items, closing],
  );
  const ufcItems = useMemo(
    () =>
      visible.filter(
        (v) =>
          isUiFinalCheck(v) &&
          v.kind === "box" &&
          v.state !== "approved" &&
          !closing.includes(v.id),
      ),
    [visible, closing],
  );
  const ufcIds = useMemo(() => ufcItems.map((v) => v.id), [ufcItems]);
  const ufc = useUfcFlow(ufcAllIds, data?.ufcMarks ?? {}, ufcIds);
  const ufcUnread = useMemo(
    () =>
      ufcItems
        .filter((v) => ufc.flow.unread.includes(v.id))
        .map((v) => ({ id: v.id, subject: v.subject })),
    [ufcItems, ufc.flow.unread],
  );
  const ufcNextExists = nextOpen(ufcIds, ufc.flow.current, ufc.flow.waiting) !== null;
  // 画面に出ていないカードが current になったら、含むまで表示を広げる。
  const currentIndex = ufc.flow.current ? visible.findIndex((v) => v.id === ufc.flow.current) : -1;
  useEffect(() => {
    if (currentIndex < 0) return;
    setListLimit((n) => limitToInclude(currentIndex, n));
  }, [currentIndex]);
  // 返事を読んだ(=そのカードの会話を開いた)ときだけ「見た」と台帳へ書く。
  // 画面に並んでいるだけでは既読にしない: 再読み込み・絞り込み切替で印が消えてしまうため(2026-11-05)。
  const seenRpc = useRpc(cardChatSeenRpc);
  const cardChatList = useRpc(cardChatListRpc);
  // 通常カードの会話を開いたら「見た」と台帳へ書く(返事の目印を消す。開いただけで書き、並べただけでは書かない)。
  const replyPaneItem = paneCardId ? (data?.items.find((v) => v.id === paneCardId) ?? null) : null;
  const paneUnread = paneCardId ? data?.cardMarks?.[paneCardId]?.unread === true : false;
  const paneItemKey = replyPaneItem?.key ?? null;
  useEffect(() => {
    if (!paneCardId || !paneUnread) return;
    void seenRpc({ id: paneCardId, key: paneItemKey })
      .then(() => reload())
      .catch(() => {
        // 書けなくても印が残るだけ(次の周期でもう一度送る)。
      });
  }, [paneCardId, paneUnread, paneItemKey, seenRpc, reload]);
  // 開いているカードが取り下げられたら、チャット欄ごと閉じる(2026-11-22 ユーザー「隠したカードの
  // チャット欄が残る」)。判定の軸は**箱の答え(`hidden`)だけ**: 一覧から消えただけ(読み込み中・一覧の遅れ)では
  // 閉じず、送信も止めない。閉じる/移る/そのままは純粋関数 `paneAction` に置き、試験で直接確かめる。
  const [takenDownId, setTakenDownId] = useState<string | null>(null);
  useEffect(() => {
    if (!paneCardId) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let tries = 0;
    const apply = (r: { hidden?: boolean; replacedBy?: string }) => {
      if (!alive) return;
      const action = paneAction(r);
      if (action.kind === "open") {
        setTakenDownId(null);
        setNotice("取り下げ済みのカードでした。代わりのカードを開きました。");
        openPane({ kind: "card", id: action.id });
        return;
      }
      if (action.kind === "close") {
        setTakenDownId(paneCardId);
        setNotice(
          "このカードは取り下げ済みです。チャット欄を閉じました(新しい発言は、代わりのカードが無ければ総司令塔の受け箱へ回ります)。",
        );
        closePane();
        return;
      }
      // 取り下げられていない。他のカードから開き直されない限り、次は一覧の更新でもう一度だけ確かめる。
      setTakenDownId(null);
      if (tries === 1) timer = setTimeout(check, 2000);
    };
    const check = () => {
      timer = null;
      if (!alive) return;
      tries += 1;
      cardChatList({ id: paneCardId, key: paneItemKey ?? undefined })
        .then(apply)
        .catch(() => {
          // 読めなければ従来どおり開いたまま(次の一覧の更新でまた確かめる)。
          setTakenDownId(null);
        });
    };
    check();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
    // cardChatList / openPane / closePane は描画ごとに変わりうるので依存に入れない。
    // 一覧が届くたびに張り直し、カードが消えたら箱に聞き直す(2026-11-22 出口レビュー指摘1・7)。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneCardId, paneItemKey, data]);
  const markSeen = useCallback(
    (id: string) => {
      const target = ufcItems.find((v) => v.id === id);
      if (!target) return;
      void seenRpc({ id: target.id, key: target.key ?? null }).catch(() => {
        // 書けなくても印が残るだけ(次に開いたときもう一度送る)。
      });
    },
    [ufcItems, seenRpc],
  );
  // 件数行の「💬 返事が届きました」から跳んだときも、その場で読んだものとして扱う。
  const chooseUfc = ufc.choose;
  const jumpToUfc = useCallback(
    (id: string) => {
      // 件数行から6件目以降へ跳ぶときは、先に表示を広げる。
      const idx = visible.findIndex((v) => v.id === id);
      if (idx >= 0) setListLimit((n) => limitToInclude(idx, n));
      chooseUfc(id);
      markSeen(id);
    },
    [chooseUfc, markSeen, visible],
  );

  const chip = (label: string, on: boolean, press: () => void) => (
    <Pressable key={label} accessibilityRole="button" style={on ? s.btnRec : s.btn} onPress={press}>
      <Text style={on ? s.btnRecText : s.btnText}>{label}</Text>
    </Pressable>
  );

  const toggleFilter = useCallback(() => setFilterOpen((v) => !v), []);
  const filterSummary = summarizeFilter({
    prio,
    sortNew,
    showDone,
    legacyOff,
    count: visible.length,
    permits: visible.filter((i) => i.kind === "permit").length,
  });

  const { selectFromHeader, refreshFromHeader, reloadN } = useHeaderNav({
    openScreen,
    shownTab,
    manualReload,
  });
  const { showAll, setToggleInfo, headerToggle } = useHeaderToggle(shownTab);

  // 幅で置き場所が変わる(右に並べる/全画面で重ねる)ので、SplitLayout へ要素ごと渡す。
  // ペインの相手は投函元スレ(2026-10-22 ユーザー決定)。まだ一覧に来ていないカードは null。
  const { answer: paneAgentId, open: openTarget } = paneTargets(paneItem, paneThreadId);
  const openPaneThread = usePaneOpenThread({
    agentId: openTarget,
    item: paneItem,
    destination: paneItem ? paneAgentId : null,
    // ペインに今出ている相手。URL の `?card=` にはカードIDしか無いので、答えるスレを添える
    // (「分からない(null)」と「同じ」を取り違えないため。round1 F2)。
    currentPane: currentPaneWithAnswer(pane, paneAgentId),
    onFold: foldPane,
    threadTitle: paneThreadTitle,
    wide,
    hosts,
    openAgent,
    onNotice: setNotice,
  });
  // 開いた画面の「このカードを完了」。カードの完了と同じ経路(数秒は元に戻せる)で、閉じたら一覧へ戻す。
  const paneDone = useCallback(() => {
    if (!paneItem) return;
    complete(paneItem);
    closePane();
  }, [paneItem, complete, closePane]);
  // eslint-disable-next-line eslint-plugin-react-perf/jsx-no-jsx-as-prop -- 同一レンダーの子として一度だけ置く
  const paneEl = pane ? (
    <CardChatPane
      item={paneItem}
      takenDown={paneCardId !== null && takenDownId === paneCardId}
      agentId={paneAgentId}
      title={paneThreadTitle ?? undefined}
      colors={c}
      compact={compact}
      width={width}
      onClose={closePane}
      onOpenThread={openPaneThread}
      onDone={paneItem?.key ? paneDone : undefined}
    />
  ) : null;

  // タブごとの中身。入れ子の三項を JSX へ書かないよう if 連鎖で組み立てる。
  let content: ReactNode;
  if (shownTab === "priority") {
    content = (
      <>
        {threadNotice ? <Text style={s.muted}>{threadNotice}</Text> : null}
        <PriorityView styles={s} colors={c} onOpenThread={openThread} />
      </>
    );
  } else if (shownTab === "bugs") {
    content = (
      <BugReportsView theme={theme} showArchived={showAll.bugs} onToggleInfo={setToggleInfo} />
    );
  } else if (shownTab === "notify") {
    content = <NotificationsView theme={theme} hostId={hostId} />;
  } else if (shownTab === "reports") {
    content = <ReportsView theme={theme} />;
  } else {
    content = (
      <View style={s.listColumn}>
        <View style={s.row}>
          {/* まだ一度も取れていない間は 0 を「0件」と誤読させない(前回の表示があればそれを出す)。
              2026-11-16: 確認箱を開いた直後が「全て 0」に見え、手で更新すると出る、と報告された。
              2026-11-17: 取得に失敗し続けたときに「読み込み中」が永久に出ないよう、
              失敗時は「取得できません」に切り替える(下の「読み込めません: …」と矛盾させない)。 */}
          {data === null ? (
            <Text style={s.muted}>{error ? "取得できません" : "読み込み中…"}</Text>
          ) : (
            UI_SCOPES.map((k) =>
              chip(`${UI_SCOPE_LABELS[k]} ${scopeNumbers[k]}`, uiScope === k, () => chooseScope(k)),
            )
          )}
          {/* 誤押ししてから戻すとき、折り畳みを開かずに1タップで決定済みを出せるよう、常に見える行へ移した
              (2026-11-21 ユーザー指摘「決定済み表示から戻せるように」)。 */}
          {data !== null ? chip("決定済みも表示", showDone, () => setShowDone((v) => !v)) : null}
        </View>
        <Pressable accessibilityRole="button" style={s.filterLine} onPress={toggleFilter}>
          {/* 未取得の間に「…0件」と出すと、チップと同じ誤読(取得前の0)がここに残る。 */}
          <Text style={s.text}>{data === null ? "一覧を読み込み中…" : filterSummary}</Text>
          <Text style={s.muted}>{filterOpen ? "▲" : "▼"}</Text>
        </Pressable>
        <BreakdownLine styles={s} />
        {filterOpen ? (
          <View style={s.row}>
            {chip("全て", prio === "all", () => setPrio("all"))}
            {(Object.keys(PRIORITY_LABEL) as (keyof typeof PRIORITY_LABEL)[]).map((k) =>
              chip(PRIORITY_LABEL[k], prio === k, () => setPrio(k)),
            )}
            {chip(sortNew ? "新しい順" : "優先度順", true, () => setSortNew((v) => !v))}
            {chip("印なし(旧形式)", !legacyOff, () => setLegacyOff((v) => !v))}
          </View>
        ) : null}
        {error ? <Text style={s.warn}>読み込めません: {error}</Text> : null}
        {data?.sources
          .filter((x) => !x.ok)
          .map((x) => (
            <Text key={x.id} style={s.warn}>
              {x.label}: {x.detail}
            </Text>
          ))}
        {notice ? <Text style={s.muted}>{notice}</Text> : null}
        {data && visible.length === 0 ? <Text style={s.muted}>判断待ちはありません</Text> : null}
        {/* PC幅は複数列(2026-10-28 ユーザー決定)。1列のときは縦に積む(すき間は listBox の gap)。 */}
        <UfcBar
          styles={s}
          colors={c}
          counts={ufc.counts}
          everHad={ufc.everHad}
          unreadItems={ufcUnread}
          onSelect={jumpToUfc}
        />
        <View style={listCols > 1 ? s.grid : s.listBox} onLayout={onListLayout}>
          {pagedVisible.map((item) => {
            const isClosing = closing.includes(item.id);
            const isUfc = isUiFinalCheck(item) && item.kind === "box";
            return (
              <View key={item.id} style={isUiFinalCheck(item) ? ufcCellStyle : cellStyle}>
                {isClosing ? (
                  <ClosingRow
                    styles={s}
                    id={item.id}
                    info={closingInfo.current.get(item.id)}
                    onUndo={undoClose}
                  />
                ) : null}
                {!isClosing && isUfc ? (
                  <UiFinalCheckCard
                    item={item}
                    styles={s}
                    colors={c}
                    compact={compact}
                    width={UFC_PANE_WIDTH}
                    agentId={threadAgentId(item)}
                    flow={ufc.flow}
                    index={ufcIds.indexOf(item.id)}
                    total={ufcIds.length}
                    visited={ufc.visited.includes(item.id)}
                    nextExists={ufcNextExists}
                    onChoose={choose}
                    onDone={complete}
                    onReject={reject}
                    onUndo={undoDecision}
                    onToggle={toggle}
                    onSent={ufc.sent}
                    onReply={ufc.replied}
                    onSelect={ufc.choose}
                    onSeen={markSeen}
                    onSkip={ufc.skip}
                  />
                ) : null}
                {!isClosing && !isUfc ? (
                  <ItemCard
                    item={item}
                    styles={s}
                    colors={c}
                    open={openId === item.id}
                    onToggle={toggle}
                    onBackground={openBackground}
                    onChoose={choose}
                    onAnswer={answer}
                    onReject={reject}
                    onComplete={complete}
                    onUndo={undoDecision}
                    ack={acks[item.id]}
                    agentId={threadAgentId(item)}
                    paneColors={c}
                    paneOpen={paneCardId === item.id}
                    replyMark={data?.cardMarks?.[item.id]}
                    anyPaneOpen={pane !== null}
                    onOpenPane={openCard}
                    onOpenReport={openCardReport}
                  />
                ) : null}
              </View>
            );
          })}
        </View>
        {hasMore ? (
          <>
            <Text style={s.muted}>
              {pagedVisible.length}件表示中・全{visible.length}件
              {sortNew ? "(新しい順)" : "(優先度の高い順)"}
            </Text>
            <Pressable accessibilityRole="button" style={s.btn} onPress={showMore}>
              <Text style={s.btnText}>次の{PAGE_SIZE}件を見る</Text>
            </Pressable>
          </>
        ) : null}
      </View>
    );
  }

  return (
    <View style={s.flex}>
      <SplitLayout styles={s} compact={compact} pane={paneEl}>
        <View style={s.flex}>
          <HeaderSlot
            show={openScreen !== undefined}
            active={shownTab}
            counts={shownCounts}
            colors={c}
            onSelect={selectFromHeader}
            onRefresh={refreshFromHeader}
            toggle={headerToggle}
            touch={touch}
          />
          <ScrollView key={reloadN} style={s.flex} contentContainerStyle={s.body}>
            <InlineToggle show={openScreen === undefined} toggle={headerToggle} styles={s} />
            {content}
          </ScrollView>
          {shownTab === "priority" ? (
            <ChatDock colors={c} agentId={PRIORITY_CHAT_AGENT_ID} />
          ) : null}
          {/* 下部バーから開いた画面(`mode` が box 以外)はタブ1枚だけなので、並びは出さない。 */}
          <TabStrip
            mode={stripMode(mode, openScreen !== undefined)}
            tabs={tabs}
            shownTab={shownTab}
            counts={shownCounts}
            selectTab={selectTab}
            styles={s}
            colors={c}
          />
        </View>
      </SplitLayout>
      {/* カードの背景を押して開いた報告。一覧の上に全画面で重ね、← 戻るでカードへ戻る。 */}
      {cardReportOverlay()}
    </View>
  );
}

/**
 * 一覧とチャットペインの並べ方。720px以上は右に並べ(一覧は残る)、
 * 狭い幅(iPhone)は右から全画面で重ねる。
 */
function SplitLayout({
  styles,
  compact,
  pane,
  children,
}: {
  styles: Styles;
  compact: boolean;
  pane: ReactNode;
  children: ReactNode;
}) {
  return (
    <View style={styles.root}>
      <View style={styles.splitRow}>
        {children}
        {compact ? null : pane}
      </View>
      {compact ? pane : null}
    </View>
  );
}

/** 幅の判定に使う値。ポップオーバーは窓が広くても箱が狭いので、測った箱幅を優先する。 */
function layoutWidth(containerWidth: number | undefined, windowWidth: number): number {
  return containerWidth ?? windowWidth;
}

/**
 * 高さの判定に使う値。箱幅を渡された(ポップオーバー)ときは**箱の幅だけで決める**ので高さは見ない
 * (窓は高くても箱は狭いため。横倒しの iPhone 判定は画面全体を描くときにだけ効かせる)。
 */
function boxHeight(containerWidth: number | undefined, windowHeight: number): number | undefined {
  return containerWidth === undefined ? windowHeight : undefined;
}

/**
 * 一覧とチャットを横に並べるか(PC 幅で出すか)。箱幅を渡された(ポップオーバー)ときは
 * 高さを見ず、箱の幅だけで決める。
 */
function isBoxWide(
  containerWidth: number | undefined,
  windowSize: { width: number; height: number },
  layout: PluginHostProps["layout"] | undefined,
): boolean {
  const width = layoutWidth(containerWidth, windowSize.width);
  return isWideLayout(
    width,
    boxHeight(containerWidth, windowSize.height),
    layout?.compact ?? false,
  );
}

/**
 * 最上部のアイコン列の動き。押した画面へ移る(今の画面なら何もしない): ユーザー判断は下部バーと同じ
 * `box-tab` 画面、それ以外は確認箱(`main`)の `?tab=`。
 * 更新: 判断一覧は取り直しの成否を返す。他の画面は各画面が開いた時に取り直すので、作り直して取らせる。
 */
function useHeaderNav({
  openScreen,
  shownTab,
  manualReload,
}: {
  openScreen: ((input: { screenId: string; params?: Record<string, string> }) => void) | undefined;
  shownTab: TabId;
  manualReload: () => Promise<boolean>;
}) {
  const selectFromHeader = useCallback(
    (id: HeaderTabId) => {
      if (!openScreen || id === shownTab) return;
      if (id === "items") {
        openScreen({ screenId: "box-tab" });
      } else {
        openScreen({ screenId: "main", params: { tab: id } });
      }
    },
    [openScreen, shownTab],
  );
  const [reloadN, setReloadN] = useState(0);
  const refreshFromHeader = useCallback(async () => {
    if (shownTab === "items") return manualReload();
    setReloadN((v) => v + 1);
    notifyBoxChanged();
    return true;
  }, [shownTab, manualReload]);
  return { selectFromHeader, refreshFromHeader, reloadN };
}

/**
 * バグ報告(完了済み)の「も表示」切替。ボタンはアイコン列の更新ボタンの左に置くので、
 * 出す/隠すの状態はここで持ち、画面は表示の有無とラベルだけを `setToggleInfo` で知らせる。
 */
function useHeaderToggle(shownTab: TabId) {
  const [showAll, setShowAll] = useState({ bugs: false });
  const [toggleInfo, setToggleInfo] = useState<ToggleInfo | null>(null);
  const onPress = useCallback(() => {
    if (shownTab === "bugs") {
      setShowAll((v) => ({ ...v, bugs: !v.bugs }));
    }
  }, [shownTab]);
  const headerToggle = useMemo<HeaderToggle | null>(
    () => (toggleInfo ? { ...toggleInfo, onPress } : null),
    [toggleInfo, onPress],
  );
  return { showAll, setToggleInfo, headerToggle };
}

/** アイコン列が無い画面(ポップオーバー)では、切替ボタンを一覧の先頭に出す。 */
function InlineToggle({
  show,
  toggle,
  styles,
}: {
  show: boolean;
  toggle: HeaderToggle | null;
  styles: { filterLine: object; text: object };
}) {
  if (!show || !toggle) return null;
  return (
    <Pressable accessibilityRole="button" style={styles.filterLine} onPress={toggle.onPress}>
      <Text style={styles.text}>{toggle.a11y}</Text>
    </Pressable>
  );
}

/** アイコン列を出す画面では、下の並び(TabStrip)は要らない(`items` を渡すと何も描かない)。 */
type BoxTabMode = "box" | "items" | "priority";

function stripMode(mode: BoxTabMode, hasHeader: boolean) {
  return hasHeader ? "items" : mode;
}

function HeaderSlot({ show, ...props }: { show: boolean } & ComponentProps<typeof HeaderIconBar>) {
  return show ? <HeaderIconBar {...props} /> : null;
}

type TabId = "items" | "bugs" | "notify" | "reports" | "priority";

/**
 * 出すタブの並びと現在のタブ。
 * - `box`: 確認箱そのもの。下部バーへ移した1枚(ユーザー判断)を外した3枚(PC も iPhone も同じ)
 * - `items`: 下部バーから開いた画面。そのタブだけを出す(並びは出さない)
 * 初期タブは、開いた画面ならそのタブ、確認箱ならバグ報告。
 */
function useBoxTabs(
  mode: BoxTabMode,
  initialTab: "items" | "bugs" | "notify" | "reports" | "priority" = "bugs",
  onOpenPriority?: () => void,
): {
  shownTab: TabId;
  tabs: readonly (typeof TABS)[number][];
  selectTab: (id: TabId) => void;
} {
  const [picked, setPicked] = useState<TabId | null>(null);
  const forcedTab: TabId | null = mode === "box" ? null : mode;
  const tabs = mode === "box" ? confirmBoxTabs(TABS) : TABS.filter((tb) => tb.id === forcedTab);
  // 選んだタブが今の並びに無くなったときは、選んだ値を捨てて既定へ戻す
  // (並びに無いタブの中身が出続けるのを防ぐ)。
  const valid = picked !== null && tabs.some((tb) => tb.id === picked);
  const shownTab: TabId = (valid && picked) || forcedTab || initialTab;
  const selectTab = useCallback(
    (id: TabId) => {
      if (tabSelectAction(id, onOpenPriority !== undefined) === "open-panel") {
        onOpenPriority?.();
        return;
      }
      setPicked(id);
    },
    [onOpenPriority],
  );
  return { shownTab, tabs, selectTab };
}

/** 下の並び。確認箱そのもののときだけ出す(下部バーから開いた画面はタブ1枚だけなので出さない)。 */
function TabStrip({
  mode,
  tabs,
  shownTab,
  counts,
  selectTab,
  styles: s,
  colors: c,
}: {
  mode: BoxTabMode;
  tabs: readonly (typeof TABS)[number][];
  shownTab: TabId;
  counts: Partial<Record<TabId, number>>;
  selectTab: (id: TabId) => void;
  styles: Styles;
  colors: Pick<PluginTheme["colors"], "accent" | "foregroundMuted">;
}) {
  if (mode !== "box") return null;
  return (
    <View style={s.bottomBar}>
      {/* `flexGrow:1` で等分(PC も iPhone も3枚)。狭い幅では等分を保ったまま横スクロールへ落ちる。 */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={s.tabStrip}
      >
        {tabs.map((tb) => (
          <TabButton
            key={tb.id}
            tab={tb}
            on={shownTab === tb.id}
            styles={s}
            accent={c.accent}
            muted={c.foregroundMuted}
            count={counts[tb.id] ?? 0}
            onSelect={selectTab}
          />
        ))}
      </ScrollView>
    </View>
  );
}

const TABS: { id: TabId; label: string; Icon: typeof InboxIcon }[] = [
  { id: "items", label: "判断待ち", Icon: InboxIcon },
  { id: "bugs", label: "Toposバグ報告", Icon: BugIcon },
  { id: "notify", label: "通知", Icon: BellIcon },
  { id: "reports", label: "報告", Icon: ReportIcon },
  { id: "priority", label: "優先順位", Icon: ListIcon },
];

/** バッジ用の件数。30秒毎 + 決定/既読の直後(`notifyBoxChanged`)に取り直す。 */
function useBadgeCounts(): Partial<Record<TabId, number>> {
  const count = useRpc(confirmBoxCountRpc);
  const [n, setN] = useState<Partial<Record<TabId, number>>>({});
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await count({});
        if (alive) {
          setN({
            items: r.open,
            bugs: r.bugs,
            notify: r.notifications,
            reports: r.reports,
          });
        }
      } catch {
        // 一時的な失敗では前回の件数を残す(バッジが消えると「未確認が無くなった」と読めるため。
        // 一覧そのものは各タブが別途読む)。
      }
    };
    void tick();
    const timer = setInterval(tick, REFRESH_MS);
    const off = onBoxChanged(() => void tick());
    return () => {
      alive = false;
      clearInterval(timer);
      off();
    };
  }, [count]);
  return n;
}

/**
 * 判断タブの上の内訳1行「いま聞ける N・裏方が書き直し中 N・残り N」。サイドバーのバッジは合計だけにしたので、
 * 内訳はここに出す(2026-10-30 ユーザー指示)。数字は判断窓口の Python が数えたものをそのまま使う。
 * 取れなければ前回の行を残す(一時的な失敗で消えると「件が無くなった」と読めるため)。
 */
function BreakdownLine({ styles }: { styles: { muted: object } }) {
  const line = useBreakdownLine();
  if (!line) return null;
  return (
    <Text style={styles.muted} testID="confirm-box-breakdown">
      {line}
    </Text>
  );
}

function useBreakdownLine(): string | null {
  const count = useRpc(confirmBoxCountRpc);
  const [line, setLine] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const r = await count({});
        // 合計が数えられなかった(null)応答では前回の行を残す。消すと「件が無くなった」と読めるため
        if (alive && r.presentableTotal !== null) {
          setLine(
            judgmentBreakdownLabel(r.presentable, r.presentableConsulting, r.presentableTotal),
          );
        }
      } catch {
        // 前回の行を残す
      }
    };
    void tick();
    const timer = setInterval(tick, REFRESH_MS);
    const off = onBoxChanged(() => void tick());
    return () => {
      alive = false;
      clearInterval(timer);
      off();
    };
  }, [count]);
  return line;
}

function TabButton({
  tab,
  on,
  styles,
  accent,
  muted,
  count,
  onSelect,
}: {
  tab: (typeof TABS)[number];
  on: boolean;
  styles: Styles;
  accent: string;
  muted: string;
  count: number;
  onSelect: (id: TabId) => void;
}) {
  const press = useCallback(() => onSelect(tab.id), [onSelect, tab.id]);
  const label = count > 0 ? `${tab.label}(${count})` : tab.label;
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={on ? SELECTED : UNSELECTED}
      style={styles.tabBtn}
      onPress={press}
    >
      {/* バッジの基準は**アイコン**。タブ幅いっぱいのボタンに absolute で置くと、幅が伸びた分だけ右へずれる
          (iPad幅で顕著)。アイコンと同じ箱に重ね、右上へのはみ出し分は箱側の余白で確保する。 */}
      <View style={styles.tabIcon}>
        <tab.Icon color={on ? accent : muted} size={24} />
        {count > 0 ? (
          <View style={styles.badgeDot}>
            <Text style={styles.badgeText} numberOfLines={1}>
              {count > 99 ? "99+" : count}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

const SELECTED = { selected: true };
const UNSELECTED = { selected: false };
/** 質問が無い項目で毎回新しい配列を作らないため(react-perf の lint 対策)。 */
const NO_QUESTIONS: NonNullable<ConfirmBoxItem["questions"]> = [];

type Styles = Record<string, object>;

/** ブラウザの保存領域(無い環境・アクセスが投げる環境では undefined)。 */
function scopeStorage(): Pick<Storage, "getItem" | "setItem"> | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/** 判断タブの絞り込みバーの1行要約。 */
function summarizeFilter({
  prio,
  sortNew,
  showDone,
  legacyOff,
  count,
  permits,
}: {
  prio: string;
  sortNew: boolean;
  showDone: boolean;
  legacyOff: boolean;
  count: number;
  permits: number;
}): string {
  const parts = [
    prio === "all" ? "全て" : PRIORITY_LABEL[prio as keyof typeof PRIORITY_LABEL],
    sortNew ? "新しい順" : "優先度順",
    showDone ? "決定済み含む" : "",
    legacyOff ? "" : "旧形式含む",
    // 判断窓口の「全N件」は判断ノートだけ。Paseo の承認待ちは別枠なので、含むときは内訳を出す
    // (バッジが窓口の件数より大きく見える理由を画面で分かるようにする。2026-10-27)
    permits > 0 ? `${count}件(うちPaseo承認待ち${permits}件)` : `${count}件`,
  ];
  return parts.filter(Boolean).join(" · ");
}

/**
 * ペイン見出しの「スレを開く」のハンドラ。PC幅(wide)は右カラムで、狭い幅は従来どおり遷移で開く
 * (2026-10-25 ユーザー指示)。2026-10-27: 宛先を一覧で確かめ、無ければ持ち主のスレへ振り替える
 * (`openThreadInPane`)。開けなかった/振り替えた理由は画面の1行(`onNotice`)に出す。
 */
function usePaneOpenThread({
  agentId,
  item,
  destination,
  currentPane,
  onFold,
  threadTitle,
  wide,
  hosts,
  openAgent,
  onNotice,
}: {
  /** 開くスレ(投函に `thread_id` があれば投函元そのもの)。無ければ宛先決めが持ち主へ振り替える。 */
  agentId: string | null;
  item: ConfirmBoxItem | null;
  /** この欄に答えるスレ。開くスレが閉じていて宛先が決まらないときの次点。 */
  destination: string | null;
  /** 確認箱のペインに今出ている相手(カードは答えるスレ付き)。開くスレがこれと同じなら主ペイン化。 */
  currentPane: OpenThreadContext["currentPane"];
  /** 同じ相手を主ペインで開き直すとき、確認箱のペインを外す。 */
  onFold: () => void;
  threadTitle: string | null;
  wide: boolean;
  hosts: ReturnType<typeof useHosts>;
  openAgent: ((input: { agentId: string; placement?: "right" }) => Promise<void>) | undefined;
  onNotice: (text: string) => void;
}): (() => void) | undefined {
  // 宛先の検証に使う司令塔のID。カードを開いている間だけ引く(スレ直接=カード無しでは不要)。
  const coordinators = useCoordinatorTargets(item !== null);
  const notice = useCallback((text: string) => void onNotice(text), [onNotice]);
  // 引退した壁打ちの印はサーバ(`topos.confirmbox.retired`)で見る(2026-11-22 束ねJ-1)。
  // 画面側(client bundle)は Node の fs を読めず、`fetch_agent_request`(=refresh)自体がアーカイブを解くので、
  // 状態を引く前に止めなければならない。判定前(未取得・失敗)はどちらも触らない=止まる側(fail-closed)。
  const retired = useRpc(walltalkRetiredRpc);
  // 引退の判定は確認箱の表示中だけ覚える(相手が変わったら取り直すので、キーはスレID)。
  const retiredChecked = useRef(new Map<string, boolean>());
  return useMemo(() => {
    if ((!agentId && !destination) || !openAgent) return undefined;
    const next = destination && destination !== agentId ? destination : null;
    const checkRetired = async (): Promise<boolean> => {
      const ids = [agentId, next].filter((id): id is string => Boolean(id));
      const on: string[] = [];
      for (const id of ids) {
        let flag = retiredChecked.current.get(id);
        if (flag === undefined) {
          let isRetired: boolean;
          try {
            isRetired = (await retired({ agentId: id, fallbackId: null })).retired;
          } catch {
            isRetired = true;
          }
          flag = isRetired;
          retiredChecked.current.set(id, isRetired);
        }
        if (flag) on.push(id);
      }
      return on.length > 0;
    };
    const input = {
      serverId: hosts.find((h) => h.status === "online")?.serverId ?? "",
      target: agentId,
      // 開くスレが閉じていて宛先が決まらないときの次点(この欄に答えるスレ)。
      ...(next ? { destination: next } : {}),
      context: {
        currentPane,
        // 同じ相手なら主ペイン化するかは、**実際に開いた後**の宛先で判定する(`open-pane-thread.ts`)。
        // ここで URL の相手から先に決めると、宛先が振り替わったときに誤って畳む。
        ...(wide ? { placement: "right" as const } : {}),
        title: item !== null ? (item.subject ?? threadTitle) : null,
        coordinatorId: coordinators?.agentId ?? null,
        hubIds: coordinators?.hubIds,
        direct: item === null,
      },
      open: openAgent,
      onFold,
      onNotice: notice,
      checkRetired,
    };
    return () => void openThreadInPane(input);
  }, [
    agentId,
    destination,
    currentPane,
    onFold,
    openAgent,
    wide,
    item,
    threadTitle,
    coordinators,
    hosts,
    notice,
    retired,
    retiredChecked,
  ]);
}

/**
 * ペインに出す2つの相手。カードが無い(スレ直接)ときはどちらも URL のスレそのもの。
 * - `answer` … この欄に答えるスレ(チャットの送り先)。
 * - `open`   … 「スレを開く」の宛先(投函元)。答えるスレ(親)は、開くスレが閉じているときの次点。
 */
/**
 * ペインの相手に「カードのときは答えるスレ」を添える。`paneItem` を引けていない(まだ一覧に来ていない)間は
 * 答えるスレが分からないので、そのカードを開くスレと同じ扱いにはしない(畳まない=右に開く)。
 */
function currentPaneWithAnswer(
  pane: ReturnType<typeof useCardPaneRoute>["pane"],
  answerId: string | null,
): OpenThreadContext["currentPane"] {
  if (pane?.kind !== "card") return pane;
  return { kind: "card", id: pane.id, answerId };
}

function paneTargets(
  paneItem: ConfirmBoxItem | null,
  paneThreadId: string | null,
): { answer: string | null; open: string | null } {
  if (!paneItem) return { answer: paneThreadId, open: paneThreadId };
  return {
    answer: threadAgentId(paneItem),
    open: resolveOpenThreadId(paneItem),
  };
}

/**
 * この欄に答えるスレ(=チャットの送り先)。サーバが決めた `threadRef`(投函元の親)を使う。
 * 「スレを開く」の宛先は別(`resolveOpenThreadId` = 投函に `thread_id` があれば投函元そのもの)。
 */
/** カード内の会話は幅を自分で決めない(右ペインの幅調整は使わない)。 */
const UFC_PANE_WIDTH = 0;

function threadAgentId(item: ConfirmBoxItem): string | null {
  const id = item.threadRef?.kind === "paseo_agent" ? item.threadRef.id : item.agentId;
  // 短縮IDは宛先にできない(送信が必ず失敗する)。「投函元が無い」と同じ扱いで総司令塔へ振り替える。
  return isUsableAgentId(id) ? id : null;
}

function formatCreated(ts: number): string {
  // 単位はソースにより秒/ミリ秒。年月日として読めない値(連番等)は出さない。
  let ms = 0;
  if (ts > 1e12) ms = ts;
  else if (ts > 1e9) ms = ts * 1000;
  if (ms === 0) return "日時なし";
  const d = new Date(ms);
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

/** 選択肢の記号。id が a〜f / 1 桁の英数ならそれ、そうでなければ 1 始まりの番号。 */
function optionSymbol(option: ConfirmBoxItem["options"][number], index: number): string {
  return /^[a-z0-9]$/i.test(option.id) ? option.id : String(index + 1);
}

/** 選択肢の文に「(推奨)」を添える。すでに文言に「推奨」が入っているものは二重にしない。 */
function withRecommended(label: string, rec: boolean): string {
  // 「(推奨)」だけが次の行に落ちないよう、語の途中で折れない字で前の語に繋ぐ。
  return rec && !label.includes("推奨") ? `${label}⁠(推奨)` : label;
}

function OptionButton({
  item,
  option,
  symbol,
  styles,
  disabled,
  onChoose,
}: {
  item: ConfirmBoxItem;
  option: ConfirmBoxItem["options"][number];
  /** 指定時は記号だけのボタンにする(文章は別途、平文で全文を出す)。 */
  symbol?: string;
  styles: Styles;
  /** 受け取り表示の間は押せなくする(押せたか分からない・二度押しを防ぐ)。 */
  disabled?: boolean;
  onChoose: (item: ConfirmBoxItem, optionId: string) => Promise<void>;
}) {
  const rec = option.id === item.recommended;
  const base = rec ? styles.btnRec : styles.btn;
  const baseText = rec ? styles.btnRecText : styles.btnText;
  // 記号チップだけを指で押せる大きさ(タッチ幅は 44×44)に広げる。permit の文言ボタンはそのまま。
  const box = symbol ? StyleSheet.flatten([base, styles.optionChip]) : base;
  const press = useCallback(() => void onChoose(item, option.id), [onChoose, item, option.id]);
  // 押せないことが見た目でも分かるようにする(押した直後の「受け取りました」の間だけ薄くする)。
  const btnStyle = disabled ? StyleSheet.flatten([box, styles.off]) : box;
  const textStyle = disabled ? StyleSheet.flatten([baseText, styles.off]) : baseText;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={symbol ? `${symbol}: ${option.label}` : undefined}
      disabled={disabled}
      style={btnStyle}
      onPress={press}
    >
      <Text style={textStyle}>
        {/* 語の途中で折らない(2026-11-07 指摘「(推／奨)」)。題と同じ joinTitleWords を使う。
            「(推奨)」も語の途中で折れないよう、印を付けてから joinTitleWords に渡す。 */}
        {symbol ?? joinTitleWords(withRecommended(option.label, rec))}
      </Text>
    </Pressable>
  );
}

/**
 * 選択肢の説明行そのものを押せるようにする(2026-11-10 指摘「カードのCが押せない」)。
 * 記号チップは 35×44 しかなく、読んでいる説明の行(「c 案C: …」)を押すと無反応だった。
 * 行全体を第二の的にする。ふだんの見た目は変えず、押下中だけ薄い背景を敷く。
 * `accessibilityLabel` は付けない(チップ側の「c: …」と重複し、既存の自動操作の掴み先が曖昧になる)。
 */
function PlainOptionRow({
  item,
  option,
  symbol,
  styles,
  disabled,
  onChoose,
}: {
  item: ConfirmBoxItem;
  option: ConfirmBoxItem["options"][number];
  /** 行の先頭に出す記号(a b c / 1 2 3)。 */
  symbol: string;
  styles: Styles;
  /** 受け取り表示の間は押せなくする。 */
  disabled?: boolean;
  onChoose: (item: ConfirmBoxItem, optionId: string) => Promise<void>;
}) {
  const rec = option.id === item.recommended;
  const press = useCallback(() => void onChoose(item, option.id), [onChoose, item, option.id]);
  const rowStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => {
      if (disabled) return StyleSheet.flatten([styles.plainRow, styles.off]);
      return pressed
        ? StyleSheet.flatten([styles.plainRow, styles.plainRowPressed])
        : styles.plainRow;
    },
    [styles, disabled],
  );
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      style={rowStyle}
      onPress={press}
      testID={`option-row-${option.id}`}
    >
      <Text style={styles.text}>
        <Text style={styles.plainSymbol}>{symbol}</Text>
        {"  "}
        {joinTitleWords(withRecommended(option.label, rec))}
      </Text>
    </Pressable>
  );
}

/** 選択肢の文章は平文で全文を折り返して出し、ボタンは記号(a b c / 1 2 3)だけを1列に並べる。
 * 承認待ち(permit)の許可/拒否は文言が短いので従来どおり文言ボタン。 */
function PlainOptions({
  item,
  styles,
  disabled,
  onChoose,
}: {
  item: ConfirmBoxItem;
  styles: Styles;
  /** 受け取り表示の間は押せなくする。 */
  disabled?: boolean;
  onChoose: (item: ConfirmBoxItem, optionId: string) => Promise<void>;
}) {
  if (item.kind === "permit") {
    return (
      <View style={styles.row}>
        {item.options.map((o) => (
          <OptionButton
            key={o.id}
            item={item}
            option={o}
            styles={styles}
            disabled={disabled}
            onChoose={onChoose}
          />
        ))}
      </View>
    );
  }
  return (
    <View style={styles.plainBlock}>
      {item.options.map((o, i) => (
        <PlainOptionRow
          key={o.id}
          item={item}
          option={o}
          symbol={optionSymbol(o, i)}
          styles={styles}
          disabled={disabled}
          onChoose={onChoose}
        />
      ))}
      <View style={styles.row}>
        {item.options.map((o, i) => (
          <OptionButton
            key={o.id}
            item={item}
            option={o}
            symbol={optionSymbol(o, i)}
            styles={styles}
            disabled={disabled}
            onChoose={onChoose}
          />
        ))}
      </View>
    </View>
  );
}

/**
 * 完了/却下を押した直後の置き換え行。数秒のあいだ「元に戻す」が効く(猶予が切れると台帳へ書かれて消える)。
 * 却下にコメントは要らない(2026-11-06 ユーザー指示)。理由を書きたいときは 💬 会話で投函元へ伝える。
 */
function ClosingRow({
  styles,
  id,
  info,
  onUndo,
}: {
  styles: Styles;
  id: string;
  info: { subject: string; kind: CloseKind } | undefined;
  onUndo: (id: string) => void;
}) {
  const undo = useCallback(() => onUndo(id), [onUndo, id]);
  const what = info?.kind === "reject" ? "却下" : "完了";
  return (
    <View style={styles.rejectBox}>
      <Text style={styles.text} numberOfLines={2}>
        {what}にしました: {info?.subject ?? ""}
      </Text>
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${what}を元に戻す`}
          style={styles.btnRec}
          onPress={undo}
        >
          <Text style={styles.btnRecText}>元に戻す</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** 拡大表示の間だけ置くコメント送信用の会話部品を、画面に出さないための入れ物。 */
const HIDDEN_PANE = { display: "none" as const };

function noopPaneClose() {
  /* 画面に出さない会話部品なので、閉じる操作は無い */
}

// 既存の指摘(complexity 22。コメント欄の配線で2増えた)。カードの分岐を割る作業は今回の変更と
// 無関係なので触らない(2026-11-06)。
// oxlint-disable-next-line eslint/complexity
function ItemCard({
  item,
  styles,
  colors,
  open,
  onToggle,
  onBackground,
  onChoose,
  onAnswer,
  onReject,
  onComplete,
  onUndo,
  ack,
  agentId,
  paneColors,
  paneOpen,
  anyPaneOpen,
  onOpenPane,
  onOpenReport,
  replyMark,
}: {
  /** 押した直後の「受け取りました」。押せた瞬間に立てる(サーバーの返事は待たない)。 */
  ack?: AckState;
  /** 送信後の返事待ち / 返事が届いた印(台帳から作ったもの)。無ければ出さない。 */
  replyMark?: { waiting: boolean; unread: boolean };
  item: ConfirmBoxItem;
  styles: Styles;
  colors: QuestionAnswerColors;
  open: boolean;
  onToggle: (id: string) => void;
  onBackground: () => void;
  onChoose: (item: ConfirmBoxItem, optionId: string) => Promise<void>;
  onAnswer: (item: ConfirmBoxItem, answers: Record<string, string>) => Promise<void>;
  onReject: (item: ConfirmBoxItem) => void;
  /** カードを完了にして閉じる(「完了」ボタン。画像コメントでは閉じない)。 */
  onComplete: (item: ConfirmBoxItem) => void;
  /** 決定済みカードを未決定へ戻す(「戻す」ボタン。1回目は確かめ表示、2回目で実行)。 */
  onUndo: (item: ConfirmBoxItem) => Promise<void>;
  /** 投函元スレの agent ID。画像のコメントを送る相手を決めるのに使う(無ければ null)。 */
  agentId: string | null;
  /** テーマ色(会話部品に渡す)。 */
  paneColors: PaneColors;
  /** このカードの会話ペインが開いているか(枠の強調と 💬 ボタンの表示に使う)。 */
  paneOpen: boolean;
  /** 右ペインが(どの相手でも)開いているか。開いている間だけ、件名の押下でペインの相手を切り替える。 */
  anyPaneOpen: boolean;
  onOpenPane: (item: ConfirmBoxItem) => void;
  /** カードの背景(本文の余白)を押したとき、その報告の全文を開く。 */
  onOpenReport: (item: ConfirmBoxItem) => void;
}) {
  const [bgOpen, setBgOpen] = useState(false);
  // 「戻す」は1回押しで実行しない。1回目で確かめ表示にし、4秒以内にもう一度押したときだけ実行する。
  const [undoArmed, setUndoArmed] = useState(false);
  useEffect(() => {
    if (!undoArmed) return undefined;
    const t = setTimeout(() => setUndoArmed(false), 4000);
    return () => clearTimeout(t);
  }, [undoArmed]);
  // 「戻す」の実行中だけ押せなくする。押した直後は「受け取りました」の印(ack)が残るが、
  // それで戻せなくしてはいけない(2026-11-21 ユーザー指摘)。誤押しの確かめは上の2回押しで足りる。
  const [undoing, setUndoing] = useState(false);
  const undoPress = useCallback(async () => {
    if (undoing) return;
    if (!undoArmed) {
      setUndoArmed(true);
      return;
    }
    setUndoArmed(false);
    setUndoing(true);
    try {
      await onUndo(item);
    } finally {
      setUndoing(false);
    }
  }, [undoArmed, onUndo, item, undoing]);
  // 送信中・受け取り済みの間だけ押せなくする。失敗表示のあとは押し直せるよう戻す
  // (「送れませんでした・もう一度」と言いながら押せない、を防ぐ)。判定は shared 側に切り出して単体テストで固定。
  const busy = optionDisabledByAck(ack);
  const footBtnStyle = busy ? StyleSheet.flatten([styles.footBtn, styles.off]) : styles.footBtn;
  const [zoom, setZoom] = useState<number | null>(null);
  // カードに出している1枚(0始まり)。複数枚は左右スワイプ/矢印で移る(縦には並べない)。
  const [shotIdx, setShotIdx] = useState(0);
  // 拡大を閉じたときは、拡大で見ていた画像へカードの1枚を合わせる。
  const closeZoom = useCallback(() => {
    setZoom((z) => {
      if (z !== null) setShotIdx(z);
      return null;
    });
  }, []);
  // 画像のコメントを送る口。カードの会話ペインと同じ部品(CardChatPane)を、拡大表示の間だけ
  // 画面に出さずに置いて使う(投函元の解決・台帳への記録・振り替えを1か所に保つ)。
  const commentSendRef = useRef<((text: string) => Promise<boolean>) | null>(null);
  // 画像へのコメントはその場で送らず、サーバーへ保存する。「完了」(や選択肢)でカードを離れるとき、
  // 保存分を画像ごとの印つきで1通にまとめて送る(UIの最終チェックと同じ決まり。2026-11-09)。
  // 閉じるのはカードの「完了」ボタンだけ。拡大表示を閉じるのは closeZoom。
  const imgc = useCardImageComments(item, commentSendRef, zoom);
  const { comments: imgComments, flush: flushImages, drop: dropImages } = imgc;
  // 拡大表示に渡すコメント欄の設定(毎回新しいオブジェクトを渡さない)。
  const lightboxComment = useMemo(
    () => ({
      label: zoom === null ? "" : captionOf(item, zoom),
      send: imgc.send,
      saved: imgc.savedAt,
      testID: "lightbox-image-composer",
    }),
    [zoom, item, imgc.send, imgc.savedAt],
  );
  const reject = useCallback(() => onReject(item), [onReject, item]);
  // 完了: 保存した画像コメントを1通にまとめて送ってから閉じる(送れなければ閉じず、保存は残す)。
  const complete = useCallback(async () => {
    if (!(await flushImages())) return;
    void dropImages();
    onComplete(item);
  }, [flushImages, dropImages, onComplete, item]);
  const completePress = useCallback(() => void complete(), [complete]);
  // 選択肢・回答でカードを離れるときも、保存したコメントを取りこぼさない。
  const chooseFlushed = useCallback(
    async (it: ConfirmBoxItem, optionId: string) => {
      if (!(await flushImages())) return;
      await onChoose(it, optionId);
    },
    [flushImages, onChoose],
  );
  const toggleBg = useCallback(() => {
    setBgOpen((v) => {
      if (!v) onBackground();
      return !v;
    });
  }, [onBackground]);
  const openPane = useCallback(() => onOpenPane(item), [onOpenPane, item]);
  // ペインの相手を切り替えるのは**件名を押したときだけ**。本文の余白(背景)の押下は報告を開くほうへ渡す。
  const switchPane = shouldSwitchPaneOnCardPress(anyPaneOpen, paneOpen) ? openPane : undefined;
  // 背景の押下で開く報告。投函時に報告のURLが渡されていないカードは押しても何も起きない
  // (`disabled` は使わない: react-native-web が中身ごと pointer-events:none にしてボタンまで死ぬ)。
  const reportUrl = reportUrlOf(item);
  const openReport = useCallback(() => onOpenReport(item), [onOpenReport, item]);
  // 件名の押下: 従来どおり展開の切替。右ペインが開いている間は、そのカードをペインの相手に切り替える。
  const headerPress = useCallback(() => {
    onToggle(item.id);
    switchPane?.();
  }, [onToggle, item.id, switchPane]);
  const deny = useCallback(() => void chooseFlushed(item, "__deny"), [item, chooseFlushed]);
  const answer = useCallback(
    (answers: Record<string, string>) =>
      void (async () => {
        if (!(await flushImages())) return;
        await onAnswer(item, answers);
      })(),
    [item, onAnswer, flushImages],
  );
  const created = useMemo(() => formatCreated(item.ts), [item.ts]);
  // 添付画像の data URI はデータが変わったときだけ作り直す(lint: jsx-no-new-object-as-prop)。
  const imageSources = useItemImageSources(item);
  const moveShot = useCallback(
    (d: -1 | 1) => setShotIdx((i) => clampShot(i, d, imageSources.length)),
    [imageSources.length],
  );
  const shown = Math.min(shotIdx, Math.max(0, imageSources.length - 1));
  const shownSource = imageSources[shown];
  const shownCaption = captionToShow(item.imageCaptions?.[shown], item.subject);
  const questions = item.questions ?? NO_QUESTIONS;
  return (
    // ペイン切替は件名の押下だけ。外枠(背景)の押下は報告を開くほうへ渡す(CardShell の中)。
    // `disabled` を渡すと react-native-web がカード全体を pointer-events:none にし、選択肢のボタンまで
    // 押せなくなる(6203a53 の切り分け)ので、押せないカードは onPress を渡さないだけで済ませる。
    <CardShell styles={styles} paneOpen={paneOpen} showReport={!!reportUrl} onReport={openReport}>
      {/* ここは素の <View> を挟まない: card の gap は直接の子にしか効かないため、挟むとカード内のすき間が消える。 */}
      <>
        {item.reporter ? <Text style={styles.reporter}>報告者: {item.reporter}</Text> : null}
        <Pressable accessibilityRole="button" onPress={headerPress}>
          <Text style={styles.badge}>
            {PRIORITY_LABEL[item.priority]} · {KIND_LABEL[item.kind]}
            {item.state === "approved" ? " · 決定済み" : ""}
            {item.onHold ? ` · ${item.onHold}(窓口では出ません)` : ""}
          </Text>
          <View style={styles.titleRow}>
            <View style={styles.titleCell}>
              <CardTitle subject={item.subject} style={styles.subject} />
            </View>
            {replyMark?.unread || replyMark?.waiting ? (
              <Text
                style={replyMark.unread ? styles.replyChipUnread : styles.replyChip}
                testID={replyMark.unread ? "card-reply-unread" : "card-reply-waiting"}
              >
                {replyMark.unread ? "💬 返事が届きました" : "返事待ち"}
              </Text>
            ) : null}
          </View>
          {open || questions.length > 0 ? null : (
            <Text style={styles.muted} numberOfLines={2}>
              {/* 本文も語の途中で折らない(2026-11-07 指摘「見えて／いる」)。 */}
              {joinTitleWords(item.summary)}
            </Text>
          )}
        </Pressable>
        {/* 押した直後の受け取り表示(2026-11-09 ユーザー指示)。サーバーの返事を待たずに出す。
            成功したら少し見せてから一覧から畳む。失敗したら残して押し直せるようにする。 */}
        {ack ? (
          <Text
            style={ack.status === "failed" ? styles.ackFail : styles.ack}
            testID={ack.status === "failed" ? "card-ack-failed" : "card-ack"}
          >
            {ackText(ack)}
          </Text>
        ) : null}
        {shownSource ? (
          <ShotCarousel
            index={shown}
            total={imageSources.length}
            onMove={moveShot}
            active={open && zoom === null}
          >
            <View key={shownSource.key} style={styles.imageItem}>
              <CardShot source={shownSource} index={shown} label="添付画像" onZoom={setZoom} />
              {shownCaption ? <Text style={styles.muted}>{shownCaption}</Text> : null}
              {imgComments.saved.some((c) => c.index === shown) ? (
                <Text style={styles.savedNote}>✓ この画像のコメントは保存済み</Text>
              ) : null}
            </View>
          </ShotCarousel>
        ) : null}
        {imgComments.saved.length > 0 ? (
          <Text style={styles.savedNote}>
            コメント {imgComments.saved.length}/{imageSources.length} 枚(完了でまとめて送ります)
          </Text>
        ) : null}
        {imgc.flushFailed ? (
          <Text style={styles.ackFail}>
            保存したコメントを送れませんでした。もう一度押してください
          </Text>
        ) : null}
        <ImageLightbox
          sources={imageSources}
          index={zoom}
          onChange={setZoom}
          onClose={closeZoom}
          colors={colors}
          comment={lightboxComment}
        />
        {/* 画像つきカードは、「完了」の一括送信に使う会話部品を画面に出さずに置く(2026-11-06)。 */}
        {imageSources.length === 0 ? null : (
          <View style={HIDDEN_PANE}>
            <CardChatPane
              item={item}
              agentId={agentId}
              colors={paneColors}
              compact
              width={1}
              onClose={noopPaneClose}
              embedded
              sendRef={commentSendRef}
            />
          </View>
        )}
        {item.state !== "approved" && questions.length > 0 ? (
          <QuestionAnswer
            questions={questions}
            colors={colors}
            disabled={busy}
            onAnswer={answer}
            onDeny={deny}
          />
        ) : null}
        {item.state !== "approved" && questions.length === 0 ? (
          <PlainOptions
            item={item}
            styles={styles}
            disabled={busy || imgc.flushing}
            onChoose={chooseFlushed}
          />
        ) : null}
        {open && questions.length === 0 ? (
          <Text style={styles.text}>{joinTitleWords(item.summary)}</Text>
        ) : null}
        {bgOpen && item.background ? (
          <Text style={styles.text}>{joinTitleWords(item.background)}</Text>
        ) : null}
        <View style={styles.footRow}>
          {item.background ? (
            <Pressable accessibilityRole="button" style={styles.footBtn} onPress={toggleBg}>
              <Text style={styles.footText}>{bgOpen ? "▼ 背景" : "▶ 背景"}</Text>
            </Pressable>
          ) : null}
          {/* 会話ボタンは1つだけ(2026-10-23 ユーザー指示)。押すと投函元スレの会話を右ペイン(狭い幅は全画面)で開く。
            実スレ画面への全面遷移(旧 ↩ スレ)は、単独ボタンからの「スレを開く」としてペインのヘッダーだけに残している。 */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="投函元スレの会話を右に開く"
            style={styles.footBtn}
            onPress={openPane}
          >
            {/* 絵文字(💬)は色を揃えられず灰色に見え、行の高さもずれる。背景と同じ ▶/▼ に揃える。 */}
            <Text style={styles.footText}>{paneOpen ? "▼ 会話" : "▶ 会話"}</Text>
          </Pressable>
          {item.key && item.state === "approved" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="この決定を取り消して未決定に戻す"
              testID="card-undo"
              disabled={undoing}
              style={undoing ? StyleSheet.flatten([styles.footBtn, styles.off]) : styles.footBtn}
              onPress={undoPress}
            >
              <Text style={styles.footText}>{undoArmed ? "もう一度押すと戻します" : "↩ 戻す"}</Text>
            </Pressable>
          ) : null}
          {item.key && item.state !== "approved" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="このカードを完了にして閉じる(数秒は元に戻せる)"
              disabled={busy}
              style={footBtnStyle}
              onPress={completePress}
            >
              <Text style={styles.footText}>{doneLabel(imgComments.saved.length, "✓ ")}</Text>
            </Pressable>
          ) : null}
          {canRejectItem(item) && item.state !== "approved" ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="この判断を却下する(コメント不要・数秒は元に戻せる)"
              disabled={busy}
              style={footBtnStyle}
              onPress={reject}
            >
              <Text style={styles.footText}>✕ 却下</Text>
            </Pressable>
          ) : null}
          <Text style={styles.created} numberOfLines={1}>
            {created}
          </Text>
        </View>
      </>
    </CardShell>
  );
}

/**
 * カードの枠。強調するのは**右ペインに出ているカードだけ**(展開しただけでは変えない)。
 * 幅は親の cellStyle が決める。外側は背景と枠、内側は余白と中身のすき間。強調で枠が1px太るぶんを内側の padding で吸収する。
 * 単なる入れ物なので、ItemCard の分岐には数えないため別の要素にしてある。
 */
function CardShell({
  styles,
  paneOpen,
  onReport,
  showReport,
  children,
}: {
  styles: Styles;
  paneOpen: boolean;
  /** 背景(本文の余白)を押したときの報告を開く。 */
  onReport?: () => void;
  /** 報告のURLがあるカードだけ押せる(無いカードは押しても何も起きない)。 */
  showReport?: boolean;
  children: ReactNode;
}) {
  // 背景押下で報告を開く(2026-11-08 ユーザー原文「確認箱の背景押したらこの報告をひらけばいいのでは？」)。
  // **`disabled` は渡さない**: react-native-web は disabled の Pressable 配下を pointer-events:none にし、
  // 中の選択肢・完了ボタンまで押せなくなる(6203a53 の切り分け)。押せないカードは onPress を渡さずに済ませる。
  // カード自身の余白(padding)がそのまま押せる範囲なので、本文の余白の端まで届く。
  return (
    <View style={paneOpen ? styles.cellActive : styles.cell}>
      <Pressable
        style={paneOpen ? styles.cardActive : styles.card}
        testID="card-report-background"
        accessibilityRole={showReport ? "button" : undefined}
        accessibilityLabel={showReport ? "このカードの報告を開く" : undefined}
        onPress={showReport ? onReport : undefined}
      >
        {children}
      </Pressable>
    </View>
  );
}
