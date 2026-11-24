/**
 * 「UIの最終チェック」専用カード(案A。2026-11-05 ユーザー決定)。
 * 左の緑帯・チップ・PC/iPhone の完成版サムネ・直した点・OK / 直してほしい / 次へ。
 *
 * - 入力欄は1つ。右ペインと同じ会話部品(CardChatPane の embedded + PaneComposer)をカードの中に常に出す。
 *   送ると投函元へ届き、そのカードは「返事待ち」で残して次の未回答カードへ進む(画像への直接コメントは
 *   返事を求めないので進めず、そのカードのまま留まる。2026-11-08)。
 * - 画像を開くと、画像ごとにコメントを付けられる(送る文の先頭に画像名の印を付ける)。コメントはその場では
 *   送らず、**サーバーへ保存**する(2026-11-09 ユーザー指示「一つの画像にコメントを付けたら保存できるように。
 *   保存したものは変更できるように。iPhoneを見てMacを見ると意見が変わるから」)。保存はどの端末からも同じに
 *   見え、書き直し・消しができる。「完了」で、その時点の保存を1通にまとめて投函元へ送る(2026-11-08 ユーザー逐語
 *   「全ての画像にコメントして完了ボタンを押したときに全部まとめて飛ばせばよくない？」)。送れたら保存を消して
 *   閉じる(送れなければ残す)。OK・次へでカードを離れるときも取りこぼさないよう、保存があれば先に同じ送信を1回行う。
 * - 今見ていないカードは1行に畳む(返事待ち・未読の返事あり・未回答)。畳んでも入力欄は載せたまま保つ。
 * 見ているカードの切り替え・件数は `useUfcFlow` / `shared/ufc-flow.ts`。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentProps } from "react";
import { Modal, Pressable, Text, View } from "react-native";
import type { ConfirmBoxItem } from "../shared/contract.js";
import { shotLabel, UFC_OK_ID } from "../shared/ui-final-check.js";
import { ufcStatus } from "../shared/ufc-flow.js";
import type { UfcCounts, UfcFlow, UfcStatus } from "../shared/ufc-flow.js";
import { doneLabel } from "../shared/done-label.js";
import { CardChatPane } from "./CardChatPane.js";
import type { PaneColors } from "./CardChatPane.js";
import { ImageCommentDock } from "./ImageCommentDock.js";
import { CardShot, CardTitle } from "./CardShot.js";
import { captionToShow } from "../shared/card-title.js";
import { useItemImageSources } from "./use-item-images.js";
import { ZoomableImage } from "./ZoomableImage.js";
import { clampShot, ShotCarousel, ShotNav, useShotSwipe } from "./ShotCarousel.js";
import { commentProgress, flushSavedComments } from "../shared/image-comments.js";
import { useImageComments } from "./use-image-comments.js";
import type { ImageComments } from "./use-image-comments.js";
import type { SavedComment } from "./ImageCommentDock.js";

type Styles = Record<string, object>;

const FIX_PREFIX = "【直してほしい】";
/** カード内の画像。1枚ずつカード幅いっぱいに大きく出し、横スワイプ/矢印で切り替える(タップで拡大)。 */
const shotItem = { gap: 4 };
const row = { flexDirection: "row" as const, gap: 8, alignItems: "flex-end" as const };
const rowWrap = { ...row, flexWrap: "wrap" as const, alignItems: "center" as const };
const bullets = { gap: 2 };
const hidden = { display: "none" as const };

function noop() {
  /* 埋め込みのペインには閉じる操作が無い */
}

/**
 * 画像ごとのコメント文(定義は `shared/card-pane.ts`)。画面ごとに書き方がぶれないよう共通化した。
 * 先頭の固定の目印で、画像名の長さや記号に関係なく「返事不要の画像コメント」と機械が見分けられる。
 */
export { imageCommentText } from "../shared/card-pane.js";

/** カードに出す画像の1行キャプション。投函側の imageCaptions を優先し、無ければ従来の当て推量。 */
function shotCaption(item: { imageCaptions?: string[] }, index: number): string {
  return item.imageCaptions?.[index] ?? shotLabel(index, index >= 2);
}

/** 画像を出すのは開いているカードとOK済みのカードだけ(畳んだカードは取りに行かない)。 */
function showsImages(currentId: string | null, item: { id: string; state: string }): boolean {
  return currentId === item.id || item.state === "approved";
}

/** 保存済みコメントを取りに行くのは、開いていて、まだOKしていないカードだけ。 */
function loadsComments(currentId: string | null, item: { id: string; state: string }): boolean {
  return showsImages(currentId, item) && item.state !== "approved";
}

/** 完了(OK)ボタンを押せないか。まとめ送信中も押せない(押しても黙って何も起きない状態を作らない)。 */
function okDisabled(sending: boolean, flushing: boolean): boolean {
  return sending || flushing;
}

/**
 * 画像コメントを受け付ける送信口。OK済みとまとめ送信中のときは null(入力欄を閉じる)。
 * 分岐をカード本体へ書かずに済ませるため、ここへ出してある。
 */
function commentSend(
  approved: boolean,
  flushing: boolean,
  send: (text: string) => Promise<boolean>,
): ((text: string) => Promise<boolean>) | null {
  if (approved || flushing) return null;
  return send;
}

/** 完了ボタンの文字。まとめ送信中は押せないことが分かるよう「送信中…」にする。 */
function doneText(flushing: boolean, commentCount: number): string {
  return flushing ? "送信中…" : doneLabel(commentCount);
}

/** 完了ボタンの下に出す1行(溜めた件数、またはまとめ送信の失敗)。出すものが無ければ null。 */
function pendingNote(failed: boolean, count: number, total: number): string | null {
  if (failed) {
    return "まとめて送れませんでした(保存したコメントは残っています。もう一度ボタンで送り直せます)";
  }
  const progress = commentProgress(count, total);
  return progress ? `${progress}(完了でまとめて送ります)` : null;
}

/**
 * 溜めた画像コメントの件数・失敗の1行と、失敗したときだけ出す逃げ道。
 * 送れない環境(投函元も総司令塔も引けない等)でカードを閉じられなくならないようにする。
 * 押すとコメントを捨てて閉じるが、黙って捨てないよう失敗時だけこのボタンを出す。
 */
function PendingFoot({
  flushFailed,
  count,
  total,
  styles,
  onDiscard,
}: {
  flushFailed: boolean;
  count: number;
  total: number;
  styles: Styles;
  onDiscard: () => void;
}) {
  const note = pendingNote(flushFailed, count, total);
  return (
    <>
      {note ? <Text style={styles.savedNote}>{note}</Text> : null}
      {flushFailed ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="コメントを送らずに完了"
          style={styles.btn}
          onPress={onDiscard}
        >
          <Text style={styles.btnText}>コメントを送らずに完了</Text>
        </Pressable>
      ) : null}
    </>
  );
}

const viewerNav = { paddingHorizontal: 12 };

/** カード内の現在の1枚(キャプション付き)。画像が無ければ何も出さない。 */
function CardShots({
  item,
  sources,
  shown,
  onMove,
  active,
  onZoom,
  mutedStyle,
  savedStyle,
  commented,
}: {
  /** この画像にコメントを保存済みか(カードの画像の下に印を出す)。 */
  commented: boolean;
  item: ConfirmBoxItem;
  sources: ReturnType<typeof useItemImageSources>;
  shown: number;
  onMove: (delta: -1 | 1) => void;
  active: boolean;
  onZoom: ComponentProps<typeof CardShot>["onZoom"];
  mutedStyle: ComponentProps<typeof Text>["style"];
  savedStyle: ComponentProps<typeof Text>["style"];
}) {
  const source = sources[shown];
  if (!source) return null;
  const caption = shotCaption(item, shown);
  return (
    <ShotCarousel index={shown} total={sources.length} onMove={onMove} active={active}>
      <View key={source.key} style={shotItem}>
        <CardShot source={source} index={shown} label={caption} onZoom={onZoom} />
        {captionToShow(caption, item.subject) ? <Text style={mutedStyle}>{caption}</Text> : null}
        {commented ? <Text style={savedStyle}>✓ この画像のコメントは保存済み</Text> : null}
      </View>
    </ShotCarousel>
  );
}

/** 画像ビューア: 大きく見て、この画像へのコメントを溜める(入力欄は他と同じ部品)。 */
function ImageViewer({
  source,
  label,
  colors,
  send,
  disabledReason,
  onClose,
  index,
  total,
  onMove,
  saved,
}: {
  index: number;
  total: number;
  onMove: (delta: -1 | 1) => void;
  /** この画像の保存済みコメントと消す操作(保存先はサーバー)。 */
  saved: SavedComment;
  source: { uri: string } | null;
  label: string;
  colors: PaneColors;
  send: ((text: string) => Promise<boolean>) | null;
  /** 送れない理由(まとめ送信中など)。入力欄の代わりに出す。 */
  disabledReason?: string | null;
  onClose: () => void;
}) {
  const st = useMemo(
    () => ({
      wrap: { flex: 1, backgroundColor: "rgba(0,0,0,0.95)", paddingTop: 40 },
      bar: { flexDirection: "row" as const, alignItems: "center" as const, gap: 12, padding: 12 },
      title: { color: "#fff", fontSize: 14, flex: 1 },
      close: { color: "#fff", fontSize: 22, paddingHorizontal: 8 },
      body: { flex: 1, padding: 12 },
    }),
    [],
  );
  // 拡大中の横の動きはパンに使うので、画像の切替は等倍のときだけ受ける。
  const scaleRef = useRef(1);
  const onScale = useCallback((s: number) => {
    scaleRef.current = s;
  }, []);
  const zoomedIn = useCallback(() => scaleRef.current > 1, []);
  const handlers = useShotSwipe(onMove, source != null, zoomedIn);
  // 書きかけの文は画像ごとに預かり、切り替えて戻っても復元する(Modal を閉じるまで保持)。
  const drafts = useRef(new Map<number, string>());
  const draftChange = useCallback(
    (t: string | undefined) => {
      // 保存文と同じ(=手で書いていない)ものは預けない。
      if (t === undefined) drafts.current.delete(index);
      else drafts.current.set(index, t);
    },
    [index],
  );
  const draft = useMemo(
    () => ({ initial: drafts.current.get(index), onChange: draftChange }),
    [index, draftChange],
  );
  return (
    <Modal visible={source != null} transparent animationType="fade" onRequestClose={onClose}>
      <View style={st.wrap}>
        <View style={st.bar}>
          <Text style={st.title}>{label}にコメント</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="閉じる" onPress={onClose}>
            <Text style={st.close}>✕</Text>
          </Pressable>
        </View>
        <View style={viewerNav}>
          <ShotNav index={index} total={total} onMove={onMove} light />
        </View>
        <View style={st.body} {...handlers}>
          {source ? <ZoomableImage uri={source.uri} label={label} onScale={onScale} /> : null}
        </View>
        {/* コメント欄は共通部品(どの画像ビューアでも必ず出す)。保存するだけでカードは閉じない・送らない(2026-11-09)。 */}
        <ImageCommentDock
          key={index}
          label={label}
          colors={colors}
          send={send}
          saved={saved}
          draft={draft}
          disabledReason={disabledReason}
          testID="ufc-image-composer"
        />
      </View>
    </Modal>
  );
}

function OrphanNote({
  show,
  style,
}: {
  show: boolean;
  style: ComponentProps<typeof Text>["style"];
}) {
  return show ? (
    <Text style={style}>投函元のスレが無いので、返事は総司令塔から届きます</Text>
  ) : null;
}

const STATUS_TEXT = {
  open: "未回答",
  waiting: "返事待ち",
  unread: "💬 返事が届きました",
} as const;

/**
 * 開いているカードのヘッダにも状態の印を出す(再読み込みで印が消えないようにするため)。
 * OK済み・未回答のときは何も出さない。分岐をここへ出してカード本体の複雑さを増やさない。
 */
function CardStateMark({
  approved,
  status,
  style,
}: {
  approved: boolean;
  status: UfcStatus;
  style: object;
}) {
  if (approved || status === "open") return null;
  return <Text style={style}>{STATUS_TEXT[status]}</Text>;
}

/**
 * 拡大している画像のコメント。入力は送信ではなくサーバーへの保存(印は「完了」の一括送信で付く)で、
 * 保存済みの本文と、その保存を消す操作(消す=空で保存)も返す。保存できたら onSaved を呼ぶ。
 */
function useZoomComment(comments: ImageComments, zoom: number | null, onSaved: () => void) {
  const { saved: all, save } = comments;
  const at = zoom ?? 0;
  const send = useCallback(
    async (text: string) => {
      const stored = await save(at, text);
      if (stored) onSaved();
      return stored;
    },
    [save, at, onSaved],
  );
  const saved = useMemo<SavedComment>(
    () => ({
      text: all.find((c) => c.index === at)?.text ?? null,
      clear: () => save(at, ""),
    }),
    [all, at, save],
  );
  return { send, saved };
}

/**
 * 決定済みカードの「↩ 戻す」。1回押しでは実行せず、1回目で確かめ表示にし、
 * 4秒以内にもう一度押したときだけ実行する(通常カードの undoPress と同じ作法)。
 * 2026-11-21 ユーザー指摘「決定済み表示から戻せるようにしてって言ったけどなおってない」。
 */
function useUndoPress(onUndo: (item: ConfirmBoxItem) => Promise<void>, item: ConfirmBoxItem) {
  const [armed, setArmed] = useState(false);
  const [undoing, setUndoing] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  const press = useCallback(async () => {
    if (undoing) return;
    if (!armed) {
      setArmed(true);
      return;
    }
    setArmed(false);
    setUndoing(true);
    try {
      await onUndo(item);
    } finally {
      setUndoing(false);
    }
  }, [armed, onUndo, item, undoing]);
  let label = "↩ 戻す";
  if (undoing) label = "戻しています…";
  else if (armed) label = "もう一度押すと戻します";
  return { press, label, undoing };
}

export function UiFinalCheckCard({
  item,
  styles,
  colors,
  compact,
  width,
  agentId,
  flow,
  index,
  total,
  visited,
  nextExists,
  onChoose,
  onDone,
  onReject,
  onUndo,
  onToggle,
  onSent,
  onReply,
  onSelect,
  onSeen,
  onSkip,
}: {
  item: ConfirmBoxItem;
  styles: Styles;
  colors: PaneColors;
  compact: boolean;
  width: number;
  /** 投函元スレの agent ID(無ければ入力欄は総司令塔へ振り替える)。 */
  agentId: string | null;
  flow: UfcFlow;
  index: number;
  total: number;
  visited: boolean;
  nextExists: boolean;
  onChoose: (item: ConfirmBoxItem, optionId: string) => Promise<void>;
  /** 完了にして閉じる(数秒は元に戻せる)。カードの「完了」ボタン専用。画像コメントでは呼ばない。 */
  onDone: (item: ConfirmBoxItem) => void;
  /** 却下(出し直して)。承認ではなく、投函元へ「却下。出し直しが要る」と届く(2026-11-24 ui-7586241cb2)。 */
  onReject: (item: ConfirmBoxItem) => void;
  /** 押し間違えた決定を取り消して未決定へ戻す(決定済みの表示から戻せるように。2026-11-21 ユーザー指摘)。 */
  onUndo: (item: ConfirmBoxItem) => Promise<void>;
  onToggle: (id: string) => void;
  onSent: (id: string) => void;
  onReply: (id: string) => void;
  onSelect: (id: string) => void;
  /** そのカードの会話を開いた(返事を読んだ)ことを台帳へ書く。 */
  onSeen: (id: string) => void;
  onSkip: () => void;
}) {
  const [zoom, setZoom] = useState<number | null>(null);
  // カードに出している1枚(0始まり)。拡大を閉じたときは拡大で見ていた画像へ合わせる。
  const [shotIdx, setShotIdx] = useState(0);
  const [sending, setSending] = useState(false);
  const [focusN, setFocusN] = useState(0);
  const okRef = useRef(false);
  const sendRef = useRef<((text: string) => Promise<boolean>) | null>(null);
  // 画像ごとのコメントはその場で送らず、サーバーへ保存して「完了」で1通にまとめる(2026-11-08 ユーザー指示、
  // 2026-11-09 に保存先を端末内の溜めからサーバーへ変更。iPhone と Mac のどちらから開いても同じものが見える)。
  const comments = useImageComments(item, loadsComments(flow.current, item));
  const { refresh, clearSent, drop } = comments;
  // 送信済みなのに消し損ねた分(次回の二重送信を防ぐ)。
  const sentButKept = useRef(new Set<string>());
  // まとめ送信中は「完了」の押し直しを無視する(二重送信を防ぐ)。
  const [flushing, setFlushing] = useState(false);
  const flushingRef = useRef(false);
  const [flushFailed, setFlushFailed] = useState(false);
  // 1画像=1カード(2026-11-06 ユーザー指示)。完成版/変更前で絞らず、そのカードの画像を全部出す。
  // 畳んだカードは画像を出さないので取りに行かない(開いたときに取る)。
  const sources = useItemImageSources(item, showsImages(flow.current, item));
  /**
   * 溜めた画像コメントを1通にまとめて送る。成功したら溜めを消して true、失敗したら残して false。
   * 溜めが空なら送らずに true(OK/次へで余計な送信をしない)。完了・OK・次への3経路がこれを通る。
   */
  const flushPending = useCallback(async (): Promise<boolean> => {
    if (flushingRef.current) return false;
    flushingRef.current = true;
    setFlushing(true);
    let sent = false;
    try {
      // 送るのはサーバーの値を取り直したもの。送れた分だけ消し、送信中に書き直された分は残す。
      sent = await flushSavedComments(
        refresh,
        clearSent,
        sendRef.current,
        (i) => shotCaption(item, i),
        sentButKept.current,
      );
    } finally {
      flushingRef.current = false;
      setFlushing(false);
    }
    // 送れなかったら保存は残す(もう一度ボタンを押せば送り直せる)。
    setFlushFailed(!sent);
    return sent;
  }, [item, refresh, clearSent]);
  const ok = useCallback(async () => {
    if (okRef.current) return;
    okRef.current = true;
    setSending(true);
    try {
      // 溜めたコメントを取りこぼさないよう、OK でも先にまとめて送る。送れなければ OK にしない。
      if (!(await flushPending())) return;
      await onChoose(item, UFC_OK_ID);
      // 完了した。保存の片付けは任意(失敗しても完了は止めない)。
      void drop();
    } finally {
      okRef.current = false;
      setSending(false);
    }
  }, [flushPending, item, onChoose, drop]);
  // 「次へ」も同じ。送れなければ次へ進まず、エラーを出して溜めを残す。
  const next = useCallback(async () => {
    if (!(await flushPending())) return;
    onSkip();
  }, [flushPending, onSkip]);
  // 送れない環境の逃げ道。押したらコメントを捨てて閉じる(黙って捨てないよう、失敗時だけ出す)。
  const discardAndDone = useCallback(() => {
    void drop();
    setFlushFailed(false);
    onDone(item);
  }, [item, onDone, drop]);
  // 会話を開く(💬)か、畳んだカードを開いたら「その返事は見た」と台帳へ書く。
  // 画面に出ているだけでは既読にしない: 再読み込み・絞り込み切替で印が勝手に消えないため。
  const focusInput = useCallback(() => {
    onSeen(item.id);
    setFocusN((n) => n + 1);
  }, [onSeen, item.id]);
  // 拡大を開くたびサーバーの保存を取り直す(別の端末で書いた/書き直したコメントを反映する)。
  const zoomOpen = zoom !== null;
  useEffect(() => {
    if (zoomOpen) void refresh();
  }, [zoomOpen, refresh]);
  const closeZoom = useCallback(() => {
    setZoom((z) => {
      if (z !== null) setShotIdx(z);
      return null;
    });
  }, []);
  const moveShot = useCallback(
    (d: -1 | 1) => setShotIdx((i) => clampShot(i, d, sources.length)),
    [sources.length],
  );
  const moveZoom = useCallback(
    (d: -1 | 1) => setZoom((z) => (z === null ? z : clampShot(z, d, sources.length))),
    [sources.length],
  );
  const shown = Math.min(shotIdx, Math.max(0, sources.length - 1));
  const done = useCallback(async () => {
    // 送れなかったら閉じない(溜めた内容は残して、もう一度「完了」で送り直せる)。
    if (!(await flushPending())) return;
    void drop();
    onDone(item);
  }, [flushPending, onDone, item, drop]);
  // 却下は溜めたコメントを送ってから閉じる(コメントを捨てない)。送れなければ閉じない。
  const rejectPress = useCallback(async () => {
    if (!(await flushPending())) return;
    void drop();
    onReject(item);
  }, [flushPending, onReject, item, drop]);
  const header = useCallback(() => onToggle(item.id), [onToggle, item.id]);
  const select = useCallback(() => {
    onSelect(item.id);
    onSeen(item.id);
  }, [onSelect, onSeen, item.id]);
  const sent = useCallback(() => onSent(item.id), [onSent, item.id]);
  // 開いているカードに返事が届いたら、その場で読んだものとして台帳へ書く。
  // 書かないと、再読み込みのたびに未読の印がよみがえる(2026-11-05)。
  const isOpenCard = flow.current === item.id;
  const replied = useCallback(() => {
    onReply(item.id);
    if (isOpenCard) onSeen(item.id);
  }, [isOpenCard, onReply, onSeen, item.id]);
  const clearFailed = useCallback(() => setFlushFailed(false), []);
  const { send: sendImageComment, saved: zoomSaved } = useZoomComment(comments, zoom, clearFailed);
  const approved = item.state === "approved";
  const undo = useUndoPress(onUndo, item);
  const isCurrent = flow.current === item.id;
  const status = ufcStatus(flow, item.id);
  const zoomSource = zoom === null ? null : (sources[zoom] ?? null);
  const fixes = useMemo(
    () =>
      (item.summary ?? "")
        .split("\n")
        .map((l) => l.replace(/^[-・*\s]+/, "").trim())
        .filter(Boolean),
    [item.summary],
  );
  const cell = useMemo(
    () => [styles.cell, { borderLeftWidth: 4, borderLeftColor: colors.accent }],
    [styles.cell, colors.accent],
  );
  const chip = useMemo(
    () => ({
      color: colors.accentForeground,
      backgroundColor: colors.accent,
      fontSize: 11,
      fontWeight: "600" as const,
      borderRadius: 10,
      paddingHorizontal: 8,
      paddingVertical: 1,
      alignSelf: "flex-start" as const,
      overflow: "hidden" as const,
    }),
    [colors.accent, colors.accentForeground],
  );
  const stateChip = useMemo(
    () => ({
      color: status === "unread" ? colors.accentForeground : colors.accent,
      backgroundColor: status === "unread" ? colors.accent : "transparent",
      fontSize: 11,
      fontWeight: "600" as const,
      borderRadius: 10,
      paddingHorizontal: 8,
      paddingVertical: 1,
      overflow: "hidden" as const,
    }),
    [status, colors.accent, colors.accentForeground],
  );

  // 見ていないカードは1行に畳む。会話を持つ(見たことがある)カードは入力欄を載せたまま隠す。
  const pane =
    !approved && (isCurrent || visited) ? (
      <View style={isCurrent ? undefined : hidden}>
        <CardChatPane
          item={item}
          agentId={agentId}
          colors={colors}
          compact={compact}
          width={width}
          onClose={noop}
          embedded
          sendRef={sendRef}
          messagePrefix={FIX_PREFIX}
          focusSignal={focusN}
          onSent={sent}
          onReply={replied}
        />
      </View>
    ) : null;

  // 畳む/開くで pane の位置と親を変えない(変えるとペインがマウントし直され、返事の検知と下書きが消える)。
  const collapsed = !isCurrent && !approved;
  return (
    <View style={cell}>
      <View style={styles.card}>
        {collapsed ? (
          <Pressable accessibilityRole="button" onPress={select}>
            <View style={rowWrap}>
              <Text style={chip}>🖼 UIの最終チェック</Text>
              <Text style={stateChip}>{STATUS_TEXT[status]}</Text>
            </View>
            <CardTitle subject={item.subject} style={styles.subject} numberOfLines={1} />
          </Pressable>
        ) : (
          <>
            <Pressable accessibilityRole="button" onPress={header}>
              <View style={rowWrap}>
                <Text style={chip}>🖼 UIの最終チェック</Text>
                <Text style={styles.muted}>{approved ? "OK済み" : `${index + 1} / ${total}`}</Text>
                {/* 開いているカードでも、返事待ち・未読は消さずに出す(再読み込みで印が消えないため)。 */}
                <CardStateMark approved={approved} status={status} style={stateChip} />
              </View>
              <CardTitle subject={item.subject} style={styles.subject} />
            </Pressable>
            <CardShots
              item={item}
              sources={sources}
              shown={shown}
              onMove={moveShot}
              active={isCurrent && zoom === null}
              onZoom={setZoom}
              mutedStyle={styles.muted}
              savedStyle={styles.savedNote}
              commented={comments.saved.some((c) => c.index === shown)}
            />
            {fixes.length > 0 ? (
              <View style={bullets}>
                <Text style={styles.muted}>直した点</Text>
                {fixes.map((f) => (
                  <Text key={f} style={styles.text}>
                    ・{f}
                  </Text>
                ))}
              </View>
            ) : null}
            {approved ? (
              <View style={rowWrap}>
                <Text style={styles.text}>✓ OK しました</Text>
                {/* 押し間違えたとき、決定済みの表示からそのまま戻せるようにする
                    (2026-11-21 ユーザー指摘「決定済み表示から戻せるようにしてって言ったけどなおってない」)。 */}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="この決定を取り消して未決定に戻す"
                  testID="ufc-undo"
                  disabled={undo.undoing}
                  style={styles.btn}
                  onPress={undo.press}
                >
                  <Text style={styles.btnText}>{undo.label}</Text>
                </Pressable>
              </View>
            ) : (
              <>
                <View style={rowWrap}>
                  {/* まとめ送信中も押せない(押しても黙って何も起きない状態を作らない)。 */}
                  <Pressable
                    accessibilityRole="button"
                    disabled={okDisabled(sending, flushing)}
                    style={styles.btnRec}
                    onPress={ok}
                  >
                    <Text style={styles.btnRecText}>
                      {sending ? "送信中…" : "OK(この見た目でよい)"}
                    </Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" style={styles.btn} onPress={focusInput}>
                    <Text style={styles.btnText}>💬 直してほしい</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="このカードを完了にして閉じる"
                    disabled={flushing}
                    style={styles.btn}
                    onPress={done}
                  >
                    <Text style={styles.btnText}>{doneText(flushing, comments.saved.length)}</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="却下して閉じる。承認ではなく、出し直しが要る(数秒は元に戻せる)"
                    testID="ufc-reject"
                    disabled={flushing}
                    style={styles.btnReject}
                    onPress={rejectPress}
                  >
                    <Text style={styles.btnRejectText}>✕ 却下(出し直して)</Text>
                  </Pressable>
                  {nextExists ? (
                    <Pressable
                      accessibilityRole="button"
                      disabled={flushing}
                      style={styles.btn}
                      onPress={next}
                    >
                      <Text style={styles.btnText}>次へ ›</Text>
                    </Pressable>
                  ) : null}
                </View>
                <PendingFoot
                  flushFailed={flushFailed}
                  count={comments.saved.length}
                  total={sources.length}
                  styles={styles}
                  onDiscard={discardAndDone}
                />
                {/* 投函元のスレがもう無いカードでも「返事待ち」は消さない(返事は総司令塔へ振り替わる)。
                    そのことが分かるよう、印の意味だけ1行で添える。 */}
                <OrphanNote show={status === "waiting" && agentId === null} style={styles.muted} />
              </>
            )}
          </>
        )}
        {pane}
      </View>
      {collapsed ? null : (
        <ImageViewer
          source={zoomSource}
          saved={zoomSaved}
          label={zoom === null ? "" : shotCaption(item, zoom)}
          colors={colors}
          // まとめ送信中はコメントを足せない(足しても送った配列に入らず、残りとして次回に回るため)。
          send={commentSend(approved, flushing, sendImageComment)}
          disabledReason={flushing ? "まとめて送信中です(終わると足せます)" : null}
          onClose={closeZoom}
          index={zoom ?? 0}
          total={sources.length}
          onMove={moveZoom}
        />
      )}
    </View>
  );
}

const barBox = { paddingTop: 8, paddingBottom: 4, gap: 6 };

/** 一覧の上の件数行。残り(返事待ちを除く)・返事待ち・未読の返事から1タップで戻る。 */
export function UfcBar({
  styles,
  colors,
  counts,
  everHad,
  unreadItems,
  onSelect,
}: {
  styles: Styles;
  colors: PaneColors;
  counts: UfcCounts;
  everHad: boolean;
  unreadItems: { id: string; subject: string }[];
  onSelect: (id: string) => void;
}) {
  if (counts.remaining + counts.waiting === 0) {
    return everHad ? <Text style={styles.text}>✓ UIの最終チェックは全部片付きました</Text> : null;
  }
  return (
    <View style={barBox}>
      <Text style={styles.text}>
        UIの最終チェック 残り {counts.remaining}件 · 返事待ち {counts.waiting}件
      </Text>
      {unreadItems.map((u) => (
        <UnreadJump key={u.id} u={u} styles={styles} colors={colors} onSelect={onSelect} />
      ))}
    </View>
  );
}

function UnreadJump({
  u,
  styles,
  colors,
  onSelect,
}: {
  u: { id: string; subject: string };
  styles: Styles;
  colors: PaneColors;
  onSelect: (id: string) => void;
}) {
  const press = useCallback(() => onSelect(u.id), [onSelect, u.id]);
  const label = useMemo(() => ({ color: colors.accent }), [colors.accent]);
  return (
    <Pressable accessibilityRole="button" style={styles.btn} onPress={press}>
      <Text style={styles.btnText} numberOfLines={1}>
        <Text style={label}>💬 返事が届きました</Text> {u.subject}
      </Text>
    </Pressable>
  );
}
