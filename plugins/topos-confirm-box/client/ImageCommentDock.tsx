/**
 * 画像を開いたときの下のコメント欄。**どの画像ビューアでも必ず出す**
 * (2026-11-06 ユーザー指示「確認箱、画像開くと下にコメント欄が出るやつとでないやつがある。コメント欄だして」)。
 *
 * コメントを付けてもカードは閉じない(2026-11-08 ユーザー逐語「1枚の画像にコメントした直後にその確認箱
 * 終了にするのやめて、僕が全部の画像を確認した後に僕が手動で完了ボタンを押します」)。閉じるのはカードの
 * 「完了」ボタンだけ。**送信は「控える」の意味**で、UI最終チェックのカードでは呼び出し側が溜めるだけで
 * 実際の送信は「完了」で1通にまとめて行う(2026-11-08 ユーザー逐語「全ての画像にコメントして完了ボタンを
 * 押したときに全部まとめて飛ばせばよくない？」)。返事は求めない(送信側で「返事不要」を明記)。
 * `send` が false を返したら(=どこにも届かなかった)入力は残して理由を出す。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { imageCommentText } from "../shared/card-pane.js";
import { PaneComposer } from "./PaneComposer.js";
import { usePaneInputTools } from "./usePaneInputTools.js";

const COMMENT_MAX = 2000;
const savedRow = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  justifyContent: "space-between" as const,
};

/** この部品が使う色だけ。UI確認カード(テーマ色)と一般カード(質問部品の色)の両方から渡せる。 */
export interface ImageCommentColors {
  accent: string;
  accentForeground: string;
  foreground: string;
  foregroundMuted: string;
  border: string;
  surface0: string;
  surface1?: string;
  surface2: string;
}

/**
 * 「保存」モード(UI最終チェック。2026-11-09)。書いた文はその場で送らずサーバーへ保存し、開き直すと
 * 保存した文が入っていて、書き直し・消しができる。`send` には印を付けない本文だけを渡す
 * (印は「完了」の一括送信で付ける)。
 */
export interface SavedComment {
  /** 保存済みの本文(無ければ null)。 */
  text: string | null;
  /** 保存を消す。消せたら true。 */
  clear: () => Promise<boolean>;
}

function useSavedSync(
  saved: SavedComment | undefined,
  setText: (f: (c: string) => string) => void
) {
  const savedText = saved?.text ?? "";
  const prev = useRef(savedText);
  // 別の端末で書き直された保存が届いたら、いま手で書き換えていない限り入力欄へ反映する。
  useEffect(() => {
    const before = prev.current;
    prev.current = savedText;
    setText((cur) => (cur === "" || cur === before ? savedText : cur));
  }, [savedText, setText]);
}

const SAVED_NOTICE = "保存しました(完了でまとめて送ります)";

export function ImageCommentDock({
  label,
  colors,
  send,
  disabledReason,
  testID,
  sentNotice,
  saved,
  draft,
}: {
  saved: SavedComment;
  /** 書きかけの預け先。initial は戻ってきたときの復元文、onChange は入力のたびに呼ぶ。 */
  draft?: { initial?: string; onChange: (text: string | undefined) => void };
  /** どの画像へのコメントか(画像名)。文の先頭に付けて投函元へ伝える。 */
  label: string;
  colors: ImageCommentColors;
  /** 1件分を渡す(渡し先が溜めるか送るかは呼び出し側)。受け取れなければ false(入力は残す)。 */
  send: ((text: string) => Promise<boolean>) | null;
  /** 送れない理由(あれば入力欄の代わりに出す)。 */
  disabledReason?: string | null;
  testID?: string;
  /** 受け取れたときの文言。溜める呼び出し側(UI最終チェックの「完了」で送る)は言い換える。 */
  sentNotice?: string;
}) {
  const [text, setText] = useState(draft?.initial ?? saved?.text ?? "");
  // 書きかけを親へ預ける(画像を切り替えて戻っても消えない)。
  const draftChange = draft?.onChange;
  useEffect(() => {
    draftChange?.(text === (saved?.text ?? "") ? undefined : text);
  }, [text, draftChange, saved?.text]);
  const [notice, setNotice] = useState("");
  // 送れた知らせを警告色(赤系)で出さないための区別(2026-11-08 出口レビュー指摘5)。
  const [noticeOk, setNoticeOk] = useState(false);
  // 送信中は押し直しを黙って無視する(2026-11-06 出口レビュー指摘4)。送信側も送信中は false を
  // 返すため、素通しすると二度押しで「送れませんでした」と誤って出てしまう。
  const busyRef = useRef(false);
  const appendDictated = useCallback(
    (said: string) => setText((cur) => cur + said),
    []
  );
  const tools = usePaneInputTools(appendDictated);
  useSavedSync(saved, setText);
  const submit = useCallback(async () => {
    const t = text.trim();
    if (!t || !send || busyRef.current) return;
    busyRef.current = true;
    let ok = false;
    try {
      ok = await send(saved ? t : imageCommentText(label, t));
    } finally {
      busyRef.current = false;
    }
    if (!ok) {
      setNoticeOk(false);
      setNotice(
        saved
          ? "保存できませんでした"
          : "送れませんでした(投函元スレに届いていません)"
      );
      return;
    }
    setText("");
    setNoticeOk(true);
    setNotice(saved ? SAVED_NOTICE : sentNotice ?? "コメントを送りました");
  }, [text, send, label, sentNotice, saved]);
  const clearSaved = useCallback(async () => {
    if (!saved || busyRef.current) return;
    busyRef.current = true;
    let ok = false;
    try {
      ok = await saved.clear();
    } finally {
      busyRef.current = false;
    }
    setNoticeOk(ok);
    setNotice(ok ? "保存したコメントを消しました" : "消せませんでした");
    if (ok) setText("");
  }, [saved]);
  const clearPress = useCallback(() => void clearSaved(), [clearSaved]);
  const submitPress = useCallback(() => void submit(), [submit]);
  // 入力欄の部品は surface1 を必須で取る。一般カードの色には無いので surface0 で埋める。
  const composerColors = useMemo(
    () => ({ ...colors, surface1: colors.surface1 ?? colors.surface0 }),
    // colors 自体が変われば surface0 も変わる(個別に並べると「余計な依存」と叱られる)。
    // oxlint-disable-next-line eslint-plugin-react-hooks/exhaustive-deps
    [colors]
  );
  const st = useMemo(
    () => ({
      dock: {
        backgroundColor: colors.surface1 ?? colors.surface0 ?? "transparent",
        paddingBottom: 12,
      },
      mark: {
        color: colors.foreground,
        fontSize: 12,
        padding: 8,
        paddingBottom: 0,
      },
      clear: {
        color: colors.foregroundMuted,
        fontSize: 12,
        padding: 8,
        textDecorationLine: "underline" as const,
      },
      notice: { color: "#ffb4a8", fontSize: 12, padding: 8 },
      noticeOk: { color: colors.foreground, fontSize: 12, padding: 8 },
    }),
    [
      colors.surface0,
      colors.surface1,
      colors.foregroundMuted,
      colors.foreground,
    ]
  );
  const justSaved = notice === SAVED_NOTICE;
  return (
    <View style={st.dock}>
      {saved?.text ? (
        <View style={savedRow}>
          {/* 保存直後の知らせと「保存済み」は同じ内容なので1行にする(保存直後は知らせ、開き直しは保存済み)。 */}
          <Text style={st.mark}>
            {justSaved ? SAVED_NOTICE : "✓ 保存済み(書き直して保存し直せます)"}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="保存したコメントを消す"
            onPress={clearPress}
          >
            <Text style={st.clear}>消す</Text>
          </Pressable>
        </View>
      ) : null}
      {notice && !(justSaved && saved?.text) ? (
        <Text style={noticeOk ? st.noticeOk : st.notice}>{notice}</Text>
      ) : null}
      {/* マイクが使えない環境で押したときの理由をここに出す(本体の composer にも案内が出る)。 */}
      {tools.toolNotice ? (
        <Text style={st.notice}>{tools.toolNotice}</Text>
      ) : null}
      <PaneComposer
        colors={composerColors}
        text={text}
        onChangeText={setText}
        tools={tools}
        disabledReason={
          send ? null : disabledReason ?? "この画面では送れません"
        }
        placeholder={
          saved ? "この画像へのコメント(保存)" : "この画像へのコメント"
        }
        maxLength={COMMENT_MAX}
        sendable={text.trim().length > 0 && send !== null}
        onSend={submitPress}
        testID={testID}
      />
    </View>
  );
}
