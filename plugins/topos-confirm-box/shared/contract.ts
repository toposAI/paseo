/**
 * 統合確認箱の RPC 契約。クライアント(app バンドル)とサーバー(デーモン内サブプロセス)の
 * 両方がこのファイルを import する。**Node/React のどちらのAPIも使わない**こと。
 *
 * データ契約の正本は2つあり、ここはその写し:
 * - 箱ストア `events-YYYYMM.jsonl`: `packages/server/src/server/confirm-box/store.ts`
 *   と `antigravity/utils/notify_box.py`(両者が同じディスク契約を共有する)
 * - 中間形式 `pending_user_decisions.jsonl`: `antigravity/utils/confirm_box_ingest.py`
 *   (投函側が書き、`ingest-pending` が箱へ流し込む。**この版では未実行の分も直接見せる**)
 */
import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";
import { isOpenState } from "./judgment-open.js";

// ---------------------------------------------------------------- 語彙(SSOTは store.ts)

/** 並び順の軸。`urgency`(緊急・push対象)とは別物。 */
export const ConfirmBoxPrioritySchema = z.enum(["blocking", "design", "normal", "info"]);
export type ConfirmBoxPriority = z.infer<typeof ConfirmBoxPrioritySchema>;

export const PRIORITIES: readonly ConfirmBoxPriority[] = ["blocking", "design", "normal", "info"];
export const DEFAULT_PRIORITY: ConfirmBoxPriority = "normal";

/** SSOT は Python 側 `notify_box.sort_items()`。順序は priority → subrank → group → ts降順。 */
export const PRIORITY_RANK: Record<ConfirmBoxPriority, number> = {
  blocking: 0,
  design: 1,
  normal: 2,
  info: 3,
};

export const PRIORITY_LABEL: Record<ConfirmBoxPriority, string> = {
  blocking: "停止中",
  design: "設計",
  normal: "通常",
  info: "参考",
};

/** 決めた時点でどこまで開いていたか(浅い→深い)。指標は `chat` 到達率だけ。 */
export const ConfirmBoxDepthSchema = z.enum(["list", "expanded", "background", "chat"]);
export type ConfirmBoxDepth = z.infer<typeof ConfirmBoxDepthSchema>;
export const DEPTHS: readonly ConfirmBoxDepth[] = ["list", "expanded", "background", "chat"];

export const ConfirmBoxStateSchema = z.enum(["new", "read", "approved"]);
export type ConfirmBoxState = z.infer<typeof ConfirmBoxStateSchema>;

/** 項目がどこから来たか。UIの出所バッジと絞り込みに使う。 */
export const ConfirmBoxKindSchema = z.enum(["box", "pending", "permit"]);
export type ConfirmBoxKind = z.infer<typeof ConfirmBoxKindSchema>;

export const KIND_LABEL: Record<ConfirmBoxKind, string> = {
  box: "箱",
  pending: "未投函",
  permit: "Paseo承認待ち",
};

// ---------------------------------------------------------------- 項目

export const ConfirmBoxOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
});
export type ConfirmBoxOption = z.infer<typeof ConfirmBoxOptionSchema>;

export const ConfirmBoxThreadRefSchema = z.object({
  kind: z.string(),
  id: z.string(),
});
export type ConfirmBoxThreadRef = z.infer<typeof ConfirmBoxThreadRefSchema>;

/**
 * 承認待ちが「質問」(Claude の AskUserQuestion / opencode の question)の時の選択肢。
 * `options` ボタン(許可/拒否)では答えられないので、質問そのものを画面へ渡す。
 * 読み替えは `shared/questions.ts`(`parseQuestions`)が行う。
 */
export const ConfirmBoxQuestionOptionSchema = z.object({
  label: z.string(),
  description: z.string().nullable(),
});
export type ConfirmBoxQuestionOption = z.infer<typeof ConfirmBoxQuestionOptionSchema>;

export const ConfirmBoxQuestionSchema = z.object({
  header: z.string(),
  question: z.string(),
  multiSelect: z.boolean(),
  allowOther: z.boolean(),
  allowEmpty: z.boolean(),
  options: z.array(ConfirmBoxQuestionOptionSchema),
  /** 上限で切り詰めた/落とした質問・選択肢がある。true ならフォームを出さない。 */
  truncated: z.boolean().default(true),
});
export type ConfirmBoxQuestion = z.infer<typeof ConfirmBoxQuestionSchema>;

export const ConfirmBoxItemSchema = z.object({
  /** 安定ID。箱は item id、中間形式は `pending:<key>`、permit は `permit:<agentId>:<permId>`。 */
  id: z.string(),
  kind: ConfirmBoxKindSchema,
  priority: ConfirmBoxPrioritySchema,
  subrank: z.number().int(),
  group: z.string().nullable(),
  subject: z.string(),
  summary: z.string(),
  background: z.string(),
  source: z.string(),
  threadRef: ConfirmBoxThreadRefSchema.nullable(),
  /**
   * 投函した側が名指ししたスレ(箱の行 `{"t":"item",…,"thread_id":…}`)。「スレを開く」の宛先はこれを
   * 最優先する(`threadRef` はサーバが投函元の親を組み立てたものなので、親が閉じていると開けない)。
   * 無い行は null。
   */
  threadId: z.string().nullable().optional(),
  /** 判断ノートの `threads:`(1本目が投函元)。判断ノート由来のカードだけ入る。 */
  threadCandidates: z.array(z.string()).optional(),
  /** 「この欄に答えるスレ」の表示(短ID+題名。未登録の投函元は明示)。判断ノート由来のカードだけ入る。 */
  answerLabel: z.string().optional(),
  /**
   * 窓口が出せない理由(裏方で検討中・保留中)。判断窓口の台帳(claims.json)に有効な検討中/回し中の印がある
   * 判断ノートだけ入る。入っている項目は一覧には出すが、バッジの件数には数えない(窓口Aも出せない件だから)。
   */
  onHold: z.string().optional(),
  stoppedCount: z.number().int(),
  /** 新着バグ報告などの報告者表示名(投函側が `reporter` に入れた場合のみ)。 */
  reporter: z.string().optional(),
  options: z.array(ConfirmBoxOptionSchema),
  recommended: z.string().nullable(),
  /** 箱の項目のみ意味を持つ(`new`/`read`/`approved`)。他は常に `new`。 */
  state: ConfirmBoxStateSchema,
  /** 緊急(push対象)。並び順には使わない。 */
  urgency: z.enum(["urgent", "normal"]),
  /**
   * 判断印(許可リスト方式)。投函側が `kind="judgment"` で投函した項目にだけ `"judgment": true` が付く
   * (箱の行・中間形式の行のどちらも同じフィールド名)。**選択肢の有無では判断と判定しない**。
   * 出所の軸の `kind`(`"box"`/`"pending"`/`"permit"`)とは別物なので名前を分けている。
   */
  judgment: z.boolean().default(false),
  /** 中間形式の `key`(決定を書き戻すときの突き合わせ)。無ければ null。 */
  key: z.string().nullable(),
  /** 決定済み(`approved`)の項目だけ入る、決めた時刻(ms)。決定済みの並び(新しい順)に使う。 */
  decidedAt: z.number().optional(),
  /** permit のみ: 承認待ちの主体。 */
  agentId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  /** permit かつ質問の時だけ入る(選択肢ボタンの代わりに質問フォームを描く)。 */
  questions: z.array(ConfirmBoxQuestionSchema).optional(),
  /** 投函側が添えた画像(base64)。1枚ずつ大きく出す(2026-11-06「1画像1カード」)。無い項目は undefined。 */
  images: z
    .array(
      z.object({
        data: z.string(),
        mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
      }),
    )
    .optional(),
  /** 各画像の1行キャプション(images と同じ順)。何の画面か・pc/iphone をカードに出す。 */
  imageCaptions: z.array(z.string()).optional(),
  /**
   * 投函時に渡された「判断のもとになった報告」の公開URL(`notify_box.deposit(report_url=…)`)。
   * カードの背景(本文の余白)を押すとこの報告の全文を開く。無いカードは押しても開かない
   * (2026-11-08 ユーザー原文「確認箱の背景押したらこの報告をひらけばいいのでは？」)。
   */
  reportUrl: z.string().optional(),
  /** 通知の束ね: 同一source+同一内容の未読をまとめた件数(2件以上のときだけ入る)。 */
  dupCount: z.number().int().optional(),
  /** 束ねた全項目の id(代表を含む)。既読にするときは全部に ack する。 */
  memberIds: z.array(z.string()).optional(),
  ts: z.number(),
});
export type ConfirmBoxItem = z.infer<typeof ConfirmBoxItemSchema>;

/** 出所ごとの状態。**空の箱を「故障」と誤読しないため**に画面へ出す。 */
export const ConfirmBoxSourceStatusSchema = z.object({
  id: ConfirmBoxKindSchema,
  label: z.string(),
  ok: z.boolean(),
  detail: z.string(),
  count: z.number().int(),
});
export type ConfirmBoxSourceStatus = z.infer<typeof ConfirmBoxSourceStatusSchema>;

// ---------------------------------------------------------------- RPC: 一覧

export const confirmBoxListRpc = defineRpc({
  name: "topos.confirmbox.list",
  input: z.object({}),
  output: z.object({
    items: z.array(ConfirmBoxItemSchema),
    sources: z.array(ConfirmBoxSourceStatusSchema),
    /** 読み出し先(画面に出す。どこを見ているか分かるようにするため)。 */
    dir: z.string(),
    generatedAt: z.number(),
    /**
     * 「カードが出せる」判断ノートの id(Python `answerable` の答え。バッジの総数と同じ出所)。
     * 一覧の各行(`vault:<id>`)がこれに入っていなければ「カード作成待ち」。null=数えられない(印を出さない)。
     * バッジの条件と一覧の条件を1か所に揃えるための印(2026-11-12)。
     */
    cardReadyNoteIds: z.array(z.string()).nullable().default(null),
    /**
     * チャット欄で決定が言われたカードの逐語 {判断ノートid: 発言}(2026-11-12)。
     * ユーザー原文「チャット欄では閉じなくていいよ。チャット欄で結論がでても、ぼくが手動で完了押します。」
     * カードは閉じず、行に「結論: ○○(チャットで決定)。完了を押すと閉じます」の印を出すためのデータ。
     */
    chatConclusions: z.record(z.string(), z.string()).default({}),
    /**
     * 「UIの最終チェック」の返事待ち・未読の印(項目id → 印)。**サーバの ask 台帳から毎回作る**
     * (画面のメモリに持たない。2026-11-05 ユーザー決定)。台帳を読めない項目は載らない。
     */
    ufcMarks: z
      .record(
        z.string(),
        z.object({
          waiting: z.boolean(),
          unread: z.boolean(),
          replies: z.number().int(),
          lastReplyAt: z.number().nullable(),
        }),
      )
      .default({}),
    /**
     * 通常カードの返事待ち・未読の印(項目id → 印)。印が立つカードだけ載る。サーバの台帳から毎回作る。
     */
    cardMarks: z
      .record(z.string(), z.object({ waiting: z.boolean(), unread: z.boolean() }))
      .default({}),
  }),
});
export type ConfirmBoxListOutput = z.infer<typeof confirmBoxListRpc.output>;

/**
 * 一覧には画像の本体(base64)を載せない(`images[i].data` は空文字。枚数と種類だけ)。
 * 4.5MBのうち約84%が画像だったため(2026-11-06 実測)。画面に出るカードの分だけこのRPCで取る。
 */
export const confirmBoxImageRpc = defineRpc({
  name: "topos.confirmbox.image",
  input: z.object({ id: z.string(), index: z.number().int().min(0) }),
  output: z.object({
    image: z
      .object({
        data: z.string(),
        mimeType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
      })
      .nullable(),
  }),
});

// ---------------------------------------------------------------- RPC: 変更の合図(即時反映用)

/** 箱の書き手(Python)が投函・取り下げ・再投函の直後に書く合図ファイルの最終更新時刻(ms)。
 * 画面はこの値が進んだ時だけ一覧とバッジを取り直す(30秒の定期取得を待たない。2026-10-24)。 */
export const boxSignalRpc = defineRpc({
  name: "topos.confirmbox.signal",
  input: z.object({}),
  output: z.object({
    /** box.signal.jsonl(項目の投函・取り下げ)。無ければ 0。 */
    box: z.number(),
    /** child_threads.signal.jsonl(子スレの完了・取り下げ・再投函)。無ければ 0。 */
    child_threads: z.number(),
  }),
});
export type BoxSignalOutput = z.infer<typeof boxSignalRpc.output>;

/**
 * 2026-11-22 束ねJ-1: そのスレが「ユーザーが手動でアーカイブした壁打ち」(引退の印 `W<N>.retired`)か。
 * 画面側(client bundle)は Node の fs を読めず、Paseo に状態を引く(`fetch_agent_request`=`refresh`)だけでも
 * アーカイブが解けるので、開く前にサーバで判定する。`fallbackId` は次点(この欄に答えるスレ)。
 */
export const walltalkRetiredRpc = defineRpc({
  name: "topos.confirmbox.retired",
  input: z.object({
    agentId: z.string(),
    fallbackId: z.string().nullable(),
  }),
  output: z.object({
    retired: z.boolean(),
    fallbackRetired: z.boolean(),
  }),
});
export type WalltalkRetiredInput = z.infer<typeof walltalkRetiredRpc.input>;

// ---------------------------------------------------------------- RPC: 件数(バッジ用)

/** バッジ用の軽い件数。一覧を3箇所(画面・サイドバー・ヘッダ)から引くと重いので分ける。 */
export const confirmBoxCountRpc = defineRpc({
  name: "topos.confirmbox.count",
  input: z.object({}),
  output: z.object({
    /** 確認箱の open 件数 N=判断窓口 `judgment_window.py` の `counts.open` と同じ対象(Vault 判断ノートの open)。
     * 数え方は `countJudgmentCounted`(ノート由来 `vault:` の項目と permit のうち `state: "new"` だけ。
     * 材料待ち・承認済み・既読、ノートを持たない古い箱の判断行は数えない)。通知・バグ報告・完了報告は数えない。 */
    open: z.number().int(),
    /**
     * `open` が数え切れているか。false のときは `open` を表示しない(「判断待ちなし」と誤読させない)。
     * 2026-10-27: Vault 判断ノートを読めないと N の対象が全部抜けて 0 件に見えていたため追加。
     * 出所(Vault・箱)のどれかが読めない、または Vault の読み取りを止める設定なら false。
     */
    openKnown: z.boolean().default(true),
    /**
     * **サイドバーのバッジの数字** = 窓口Aがいま出せる件数
     * (判断窓口 `judgment_window.py badge-count` の答えをそのまま)。窓口は1問ずつなので
     * 1=次の `next` が1件返す / 0=出せるものがない。null=数えられない(0 と区別する)。
     * Paseo 側では判定しない(open の総数を数えると、窓口が出さない件まで数えて食い違う。2026-10-28 ユーザー指摘)。
     * サイドバーのバッジはこの値をそのまま出す(open 総数や `permits` は足さない。窓口の答えを
     * 画面側で書き換えると、また数える側と選ぶ側がずれる)。
     */
    presentable: z.number().int().nullable().default(null),
    /**
     * サイドバーのバッジの「/ 総数」= 確認箱の open(未回答)総数(`badge-count` の `total`)。
     * 「出せる数/総数」の両方を出すため(2026-10-30 ユーザー指示)。窓口Aの「出せる」判定には関与しない。
     * null=数えられない(0 と区別する)。
     */
    presentableTotal: z.number().int().nullable().default(null),
    /**
     * 確認箱の内訳「裏方が書き直し中」= open のうち裏方が検討中の件数(`badge-count` の `consulting`)。
     * 確認箱の中の1行(いま聞ける N・裏方が書き直し中 N・残り N)に使う。null=数えられない。
     */
    presentableConsulting: z.number().int().nullable().default(null),
    /**
     * 数えた open のうち「ユーザーがカードのチャットで送って、返事待ち」の件数。`presentableTotal` /
     * `presentable` はこの分を引いた後の値(2026-11-08 ユーザー「送信したらバッジを消して、返事が来たらまた出す」)。
     */
    awaitingReply: z.number().int().default(0),
    /** うち priority=blocking。 */
    blocking: z.number().int(),
    /** うち Paseo の承認待ち。 */
    permits: z.number().int(),
    /** 読めなかった出所の数(0 以外なら画面で知らせる)。 */
    failedSources: z.number().int(),
    /** 通知タブの未読(選択肢を持たないお知らせのうち state=new)。 */
    notifications: z.number().int().default(0),
    /** バグ報告タブの未対応(status=new)。 */
    bugs: z.number().int().default(0),
    /** 報告タブの未読(最新の版をまだ開いていない報告書)。 */
    reports: z.number().int().default(0),
    generatedAt: z.number(),
  }),
});
export type ConfirmBoxCountOutput = z.infer<typeof confirmBoxCountRpc.output>;

// ---------------------------------------------------------------- RPC: 決定

/** 決定イベントの契約は `handoff_confirm_box_recommendation_feedback_kickoff.md` で固定。
 * ここはその**投函側**として書く(`matched` は機械計算)。 */
/** `decide` の `chosen` にこの値を渡すと「却下」(コメント必須)。選択肢 id と衝突しない予約語。 */
export const REJECT_CHOICE = "__reject";
/** Vault 判断ノート項目の key 接頭辞(server/vault-decisions.ts の VAULT_KEY_PREFIX と同値) */
export const REJECT_KEY_PREFIX = "vault:";

export const confirmBoxDecideRpc = defineRpc({
  name: "topos.confirmbox.decide",
  input: z.object({
    key: z.string(),
    chosen: z.string().nullable(),
    recommended: z.string().nullable(),
    depth: ConfirmBoxDepthSchema,
    reason: z.string(),
    source: z.string(),
  }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});
export type ConfirmBoxDecideOutput = z.infer<typeof confirmBoxDecideRpc.output>;

/**
 * 決定を取り消して未決定の列へ戻す(2026-11-18 ユーザー「落ち間違えたときに戻す手段がない」)。
 * 台帳には `{"t":"undo","key":…}` を追記する(決定の行は消さない。後の行が勝つ)。
 * Vault の判断ノートは state を open へ戻す(回答原文の行は残す)。投函元へは受け箱経由で知らせる。
 */
export const confirmBoxUndoRpc = defineRpc({
  name: "topos.confirmbox.undo",
  input: z.object({ key: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});
export type ConfirmBoxUndoOutput = z.infer<typeof confirmBoxUndoRpc.output>;

// ---------------------------------------------------------------- RPC: 既読/確認(通知・完了まとめ)

/**
 * 箱の項目を既読/承認にする。**ユーザーが画面で押した時だけ**呼ばれる
 * (自動既読はしない)。書くのは箱の `ack` イベント1行だけで、項目そのものは書き換えない。
 *
 * 完了まとめの確認は `approve`。`child_thread_registry.py` の定期 tick が
 * 「個別に ack された完了まとめ」をアーカイブする(アーカイブの実行経路は既存のまま1本)。
 */
export const confirmBoxAckRpc = defineRpc({
  name: "topos.confirmbox.ack",
  input: z.object({
    id: z.string(),
    action: z.enum(["read", "approve"]).default("read"),
  }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});
export type ConfirmBoxAckOutput = z.infer<typeof confirmBoxAckRpc.output>;

/** 通知をまとめて既読にする(`ackall`。`before` 以前の未読が対象=本体ストアと同じ意味)。 */
export const confirmBoxAckAllRpc = defineRpc({
  name: "topos.confirmbox.ackall",
  input: z.object({}),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

// ---------------------------------------------------------------- RPC: 報告タブ

/** 報告タブの1行。`agentId` が空 = 報告元不明(コメント欄を出さない)。 */
export const ReportRowSchema = z.object({
  id: z.string(),
  ts: z.number(),
  title: z.string(),
  path: z.string(),
  url: z.string(),
  agentId: z.string(),
  agentName: z.string(),
  unread: z.boolean(),
  /**
   * この報告を出したカードが完了(決定/承認)済みか。既定の一覧には出さない(消さない。
   * 「完了も表示」で開ける)。カードと報告は公開URL(`report_url`)の完全一致で結ぶ。
   */
  completed: z.boolean(),
});
export type ReportRowView = z.infer<typeof ReportRowSchema>;

export const reportsListRpc = defineRpc({
  name: "topos.confirmbox.reports.list",
  input: z.object({}),
  output: z.object({ reports: z.array(ReportRowSchema), unread: z.number().int() }),
});

/** 報告書を開く = 本文を返して**既読にする**(開いたら既読。更新されたら次の版でまた未読に戻る)。 */
export const reportsOpenRpc = defineRpc({
  name: "topos.confirmbox.reports.open",
  input: z.object({ id: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string(), markdown: z.string() }),
});

export const reportsAckAllRpc = defineRpc({
  name: "topos.confirmbox.reports.ackall",
  input: z.object({}),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** 本文中の画像(許可範囲のみ)を data URI で返す。Mac Studio 以外のクライアントでも読めるように。 */
export const reportsImageRpc = defineRpc({
  name: "topos.confirmbox.reports.image",
  input: z.object({ path: z.string() }),
  output: z.object({ ok: z.boolean(), dataUri: z.string() }),
});

/** バグ報告のスクリーンショット(ファイル名のみ受け取り、サーバーが `_feedback/screenshots/` から読む)。 */
export const feedbackScreenshotRpc = defineRpc({
  name: "topos.confirmbox.feedback.screenshot",
  input: z.object({ name: z.string() }),
  output: z.object({ ok: z.boolean(), dataUri: z.string() }),
});

/** 報告元スレへのコメント。返事は `cardChatListRpc`(id=`report:<id>`)で読む。 */
export const reportsCommentRpc = defineRpc({
  name: "topos.confirmbox.reports.comment",
  input: z.object({ id: z.string(), text: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

// ---------------------------------------------------------------- RPC: Paseo 承認待ちへの応答

/** Paseo の承認待ちに答える。**ユーザーが画面で押した時だけ**呼ばれる
 * (自動応答はしない。承認は本人の判断でしか動かさない)。 */
export const confirmBoxPermitRpc = defineRpc({
  name: "topos.confirmbox.permit",
  input: z.object({
    agentId: z.string(),
    requestId: z.string(),
    /**
     * 押された `options` の id。**サーバーが実物の `actions` と突き合わせて
     * `behavior` を決める**(クライアントに許可/拒否を名乗らせない)。
     * `null` は既定=許可。`actions` が無いプロバイダ向けの合成idは
     * `__allow` / `__deny`(`server/permits.ts` の `permitOptions()`)。
     */
    actionId: z.string().nullable(),
    /**
     * 質問(`kind:"question"`)への回答。キーは質問の header(空なら質問文)。
     * 値は選択肢のラベル(複数選択はカンマ区切り)か「その他」の自由記述。
     * サーバーが実物の質問と突き合わせて `updatedInput.answers` を組み立てる
     * (`shared/questions.ts` の `sanitizeAnswers`)。`actionId` より優先する。
     */
    answers: z.record(z.string(), z.string()).optional(),
  }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});
export type ConfirmBoxPermitOutput = z.infer<typeof confirmBoxPermitRpc.output>;

// ---------------------------------------------------------------- RPC: 開発の優先順位(台帳)

/** 台帳の1行。順位は配列の添字(先頭=1位)で持ち、`rank` フィールドは持たない(二重管理で食い違うため)。 */
export const PriorityProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  note: z.string(),
  /**
   * 担当スレ(Paseo の agent ID)。未設定は null。
   * 台帳 (`priority_ledger.json`) が SSOT で、UI は行タップでこのスレを開くだけ
   * (題名の一致などで推測しない=誤ったスレを開くよりは「未設定」と言う)。
   */
  thread: z.string().nullable(),
  /**
   * 動いている子スレから自動で足された行で、まだユーザーが動かしていない印(台帳の `new`)。
   * 画面に「新規」を出す。ユーザーが並べ替えると台帳側から外れる。
   */
  isNew: z.boolean().optional(),
  /** 動いているスレから自動で足された行(台帳の `auto`)。UIは書き戻しで落とさない。 */
  auto: z.boolean().optional(),
  /** アーカイブ済み(台帳の `archived`)。一覧には出さず、「アーカイブ済み」から戻せる。台帳からは消さない。 */
  archived: z.boolean().optional(),
  /** アーカイブした時刻(ms)と理由(`ui`=ユーザーが押した / `auto:…`=完了検知)。 */
  archivedTs: z.number().optional(),
  archivedBy: z.string().optional(),
  /**
   * 常時の方針(順位を持たない行)。一覧の順位から外し、下の「方針」欄に出す。
   * 台帳(`priority_ledger.json`)の `standing`。2026-10-28 ユーザー指示でトークン節約を移した。
   */
  standing: z.boolean().optional(),
  /**
   * いま動いている子スレの数(一覧を作った時点)。1以上ならアーカイブ前に一度確認を出す。
   * アーカイブしても子スレは止めない(一覧から外すだけ)。
   */
  running: z.number().optional(),
});
export type PriorityProject = z.infer<typeof PriorityProjectSchema>;

/** 一覧の行の「中身」(行タップで開く)。説明・関連する子スレ・開いている確認箱の判断など。
 * 進み具合は行に固定情報を持たせず、ここを開いたときに台帳を読んだ時点で作る(古い表示を残さない)。 */
export const PriorityDetailSchema = z.object({
  /** 台帳の `note`(なぜこの順位か・これまでのユーザー指示)。 */
  note: z.string(),
  /** 台帳の `thread` が指すスレ(子スレ登録簿の行)。見つからなければ null。 */
  thread: z
    .object({
      agentId: z.string(),
      title: z.string(),
      status: z.string(),
      machineState: z.string().nullable(),
      live: z.boolean().optional(),
    })
    .nullable(),
  /** 同じ題名を持つ**ほかの**子スレ(今回の目当てがまだ動いているか)。動いている順に最大10件。 */
  related: z.array(
    z.object({
      agentId: z.string(),
      title: z.string(),
      status: z.string(),
      machineState: z.string().nullable(),
      live: z.boolean().optional(),
    }),
  ),
  /** 担当スレの総数と動いている数。`related` は上限で切るので、全数はここで分かる。 */
  relatedTotal: z.number().optional(),
  relatedLive: z.number().optional(),
  /** この項目名を `project` に持つ、未決の確認箱の項目(最大10件)。 */
  pendingQuestions: z.array(z.object({ id: z.string(), subject: z.string(), ts: z.number() })),
  /**
   * 束の経過(`scripts/bundle_progress_note.py show --project` の答え。新しい順)。
   * **任意の欄**: 道具が無い・失敗・時間切れ・束に結びつかないときは無い(古いサーバーと混ざっても落ちない)。
   * `path` は Vault 内のノートの絶対パス。「ノートを開く」はこれを相対に直して使う。
   */
  bundle: z
    .object({
      id: z.string(),
      name: z.string(),
      path: z.string(),
      entries: z.array(
        z.object({
          ledgerId: z.string(),
          at: z.string(),
          title: z.string(),
          tests: z.string(),
          report: z.string(),
          lines: z.array(z.string()),
        }),
      ),
    })
    .optional(),
});
export type PriorityDetail = z.infer<typeof PriorityDetailSchema>;

export const priorityDetailRpc = defineRpc({
  name: "topos.confirmbox.priority.detail",
  input: z.object({ id: z.string() }),
  output: PriorityDetailSchema.nullable(),
});

/** 自由記述に対する返答の1行。`by` は ack(即時の受領)/ worker(解釈した結果)/ fallback。 */
export const PriorityReplySchema = z.object({
  ts: z.number(),
  re: z.number(),
  by: z.string(),
  text: z.string(),
});
export type PriorityReply = z.infer<typeof PriorityReplySchema>;

export const priorityListRpc = defineRpc({
  name: "topos.confirmbox.priority.list",
  input: z.object({}),
  output: z.object({
    projects: z.array(PriorityProjectSchema),
    /** アーカイブ済みの行(新しい順)。一覧には出さず、戻す操作だけに使う。 */
    archived: z.array(PriorityProjectSchema),
    /** 常時の方針の行(順位を持たない)。一覧の下に別枠で出す。 */
    standing: z.array(PriorityProjectSchema),
    replies: z.array(PriorityReplySchema),
    updatedTs: z.number(),
  }),
});
export type PriorityListOutput = z.infer<typeof priorityListRpc.output>;

/** ▲▼ や並べ替えで順位を直接変える。解釈(LLM)を介さないので誤解釈が起きない。 */
export const priorityMoveRpc = defineRpc({
  name: "topos.confirmbox.priority.move",
  input: z.object({ id: z.string(), toRank: z.number().int() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** 行を常時の方針(standing=true)/ 順位の一覧へ戻す(false)。台帳から消さず印だけ付け外しする(可逆)。 */
export const priorityStandingRpc = defineRpc({
  name: "topos.confirmbox.priority.standing",
  input: z.object({ id: z.string(), standing: z.boolean() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** 行をアーカイブ(archived=true)/ 戻す(false)。台帳から消さず印だけ付け外しする(可逆)。 */
export const priorityArchiveRpc = defineRpc({
  name: "topos.confirmbox.priority.archive",
  input: z.object({ id: z.string(), archived: z.boolean() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** 自由記述(「Xを上げて」)。要求を追記し、即時の受領返答を必ず1行返す。解釈と台帳更新は別プロセス。 */
export const prioritySayRpc = defineRpc({
  name: "topos.confirmbox.priority.say",
  input: z.object({ text: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

/** どの項目への質問か。箱の項目は `key` を持たないことがあるので `id` を正とする
 * (2026-10-22: 返事を箱のイベント列 `t:"reply"` に出すようになり、id で突き合わせる)。 */
const cardChatTarget = {
  id: z.string(),
  key: z.string().nullable().optional(),
};

/** カード単位のチャット。質問を追記し、即時の受領返答を1行返す(プラグインUI経由の質問に限る)。
 * 本回答は別プロセス(応答ワーカー)が箱の `t:"reply"` 行として書く。 */
export const cardChatListRpc = defineRpc({
  name: "topos.confirmbox.cardchat.list",
  /** `topic: true` = 「この話題だけ」表示(受領ackを除く)。pending も同時に返す。 */
  input: z.object({ ...cardChatTarget, topic: z.boolean().optional() }),
  output: z.object({
    /** 箱にその項目が在るか。無い id(URL 手打ち・決定済み)への送信を止めるため(2026-10-22)。 */
    found: z.boolean(),
    /** 取り下げ済み(hide された)カード。画面はチャット欄を閉じ、`replacedBy` があればそこへ開き直す(2026-11-22)。 */
    hidden: z.boolean().optional(),
    /** 取り下げたカードの代わりに作られたカードの id(無ければ無い)。 */
    replacedBy: z.string().optional(),
    messages: z.array(
      z.object({
        ts: z.number(),
        role: z.enum(["user", "reply"]),
        by: z.string(),
        text: z.string(),
      }),
    ),
    /** ペインから送って、まだ上位スレの say が無い質問(`topic: true` の時だけ入る)。 */
    pending: z
      .array(
        z.object({
          re: z.string(),
          ts: z.number(),
          state: z.enum(["waiting", "overdue"]),
          nudges: z.number(),
        }),
      )
      .optional(),
  }),
});
export type CardChatListOutput = z.infer<typeof cardChatListRpc.output>;

/** 総司令塔スレの agent ID(起こしデーモンの実行時の正本 `domains/general/coordinator_id`)。
 * 読めない/形が不正なら null。投函元が閉じているカードの質問の振り替え先。 */
export const coordinatorTargetRpc = defineRpc({
  name: "topos.confirmbox.coordinator",
  input: z.object({}),
  output: z.object({
    agentId: z.string().nullable(),
    /** ハブ(総司令塔・子司令塔)のスレID。宛先がこの中なら「この話題だけ」表示にする。 */
    hubIds: z.array(z.string()).optional(),
    /**
     * 振り替え先の候補(優先順)。`agentId` が閉じている時に次に試す。
     * 総司令塔は退役済みで `agentId` がアーカイブを指すことがあるため、その後継(裏方1)を載せる。
     * 生死は端末がデーモンへ聞いて選ぶ(`pickCoordinatorTarget`)。
     */
    fallbackIds: z.array(z.string()).optional(),
    /** 役割の統一で退役した旧宛先。thread_ref がこれなら現在の総司令塔へ読み替える。 */
    retiredIds: z.array(z.string()).optional(),
  }),
});

/** ペインからの質問。台帳へ `t:"chat"`(source:"pane", target=宛先スレ)を書き、返信IDを返す。
 * 返事は上位スレが `confirm_box_reply.py say --re <返信ID>` で書く(方式a)。
 * `queued:true` は受け箱(通知まとめ)へ溜める質問。宛先へはダイジェストで届くので、
 * 3分の催促・詫びの起点にしない(2026-11-08。Python 側 `pane_status` が queued を外す)。 */
export const cardChatAskRpc = defineRpc({
  name: "topos.confirmbox.cardchat.ask",
  input: z.object({
    ...cardChatTarget,
    text: z.string(),
    target: z.string(),
    queued: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
    replyId: z.string().optional(),
  }),
});

/** ペインの発言を受け箱(notify_digest)へ溜める。2026-11-08 ユーザー逐語「これも一箇所に貯めておいて
 * 5分おきに確認するシステムに入れればいいじゃん」。`ok:true` なら送らずに溜まった(投函元へはまとめ通知で届く)。
 * `ok:false` は溜められない環境・故障なので、呼び手は従来どおり今すぐ送る。
 *
 * `id`/`key`/`replyId` を渡すと、**溜まった時だけ**台帳へ `queued`(受け箱へ溜めた質問)を追記する。
 * 溜まる前に立てると、溜めに失敗して直接送信へ倒れた質問が催促・詫びの対象から永久に外れる
 * (2026-11-08 出口レビュー指摘1)。 */
export const cardChatEnqueueRpc = defineRpc({
  name: "topos.confirmbox.cardchat.enqueue",
  input: z.object({
    dest: z.string(),
    text: z.string(),
    id: z.string().optional(),
    key: z.string().nullable().optional(),
    replyId: z.string().optional(),
  }),
  output: z.object({ ok: z.boolean() }),
});

/** 溜められなかった発言を宛先の画面に出さず送る(`--system-notify`)。ok:false は従来の直接送信へ倒す。 */
export const cardChatSilentSendRpc = defineRpc({
  name: "topos.confirmbox.cardchat.silentsend",
  input: z.object({ dest: z.string(), text: z.string() }),
  output: z.object({ ok: z.boolean() }),
});

/** ペインの送信が失敗した質問を取り消す(待ち表示・催促・集計から外す)。 */
export const cardChatCancelRpc = defineRpc({
  name: "topos.confirmbox.cardchat.cancel",
  input: z.object({ ...cardChatTarget, replyId: z.string() }),
  output: z.object({ ok: z.boolean() }),
});

/** カードの返事を画面で見た印。未読(「💬 返事が届きました」)を消す。 */
export const cardChatSeenRpc = defineRpc({
  name: "topos.confirmbox.cardchat.seen",
  input: z.object({ ...cardChatTarget }),
  output: z.object({ ok: z.boolean() }),
});

export const cardChatSayRpc = defineRpc({
  name: "topos.confirmbox.cardchat.say",
  input: z.object({ ...cardChatTarget, text: z.string() }),
  output: z.object({ ok: z.boolean(), message: z.string() }),
});

// ---------------------------------------------------------------- 共有ヘルパ(純関数)

/** 並び順。SSOT(Python `notify_box.sort_items()` / TS `compareConfirmBoxItems()`)の写し。
 * `group` を挟むのは同じ背景を共有する判断を一覧で連続させるため。 */
export function compareConfirmBoxItems(a: ConfirmBoxItem, b: ConfirmBoxItem): number {
  const byPriority = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (byPriority !== 0) return byPriority;
  if (a.subrank !== b.subrank) return a.subrank - b.subrank;
  const ag = a.group ?? "";
  const bg = b.group ?? "";
  if (ag !== bg) return ag < bg ? -1 : 1;
  return b.ts - a.ts;
}

/**
 * 判断タブに流す項目。**許可リスト方式**: 明示の判断印 `judgment: true` を持つ項目だけ。
 *
 * - `permit`(Paseo の承認待ち)は、プラグインが Paseo 実物から作る別枠なので常に判断
 *   (回答なしの指定でも許可/拒否を選ぶ)。
 * - 箱・中間形式は `judgment === true` のものだけ。**選択肢の有無は見ない**。
 *   印の無い項目は、選択肢が付いていても判断タブには出ない(通知タブ/専用タブ側)。
 *   印を付けるのは投函側(`notify_box.deposit(judgment=True)` が `"judgment": true` を書く)。
 * - 印の無い旧形式の選択肢つき項目は `judgmentTabRows(..., { legacy: true })` でのみ見られる。
 */
/**
 * 「却下」ボタンを出す項目か。Vault の判断ノート由来(key が `vault:` 始まり・judgment 印あり)だけ。
 * 却下の伝達(superseded + rejected_at → 投函元の子スレ)はノート経由なので、ノートの無い項目には出さない。
 * 承認待ち(permit)には出さない(拒否ボタンが既にある)。key が無いと却下を記録できない。
 */
export function canRejectItem(item: ConfirmBoxItem): boolean {
  return (
    item.kind !== "permit" && item.judgment === true && !!item.key?.startsWith(REJECT_KEY_PREFIX)
  );
}

/** 却下コメントの検査。空白だけは不可(コメント必須)。通れば前後の空白を除いた本文を返す。 */
export function rejectComment(text: string): string | null {
  const t = text.trim();
  return t ? t : null;
}

/**
 * カードとして読める中身があるか。**箱(`kind: "box"`)の判断印つき**で、本文(まとめ・背景)も
 * 選択肢・質問・画像も無い行は判断タブに並べない(2026-11-21 ユーザー「バッジ1つだけど、中見ると4件」)。
 * 件名だけの行は中身と見なさない(件名は一覧の見出しであって、答える材料ではない)。
 * 中身の無い行は**判断のまま**一覧とバッジから外す(通知へは回さない。通知にすると
 * `ackReject` が既読で閉じることを許し、誰も答えていない判断が黙って閉じる)。
 * permit と Vault ノート由来(`kind: "pending"`)は中身の有無に関わらず判断として扱う
 * (permit は拒否ボタンが本体、ノートは本文を Vault 側が持つ)。
 */
export function hasCardContent(item: ConfirmBoxItem): boolean {
  if (item.kind !== "box") return true;
  if (item.options.length > 0 || (item.questions?.length ?? 0) > 0) return true;
  if (item.summary.trim() !== "" || item.background.trim() !== "") return true;
  return (item.images?.length ?? 0) > 0;
}

export function isJudgmentItem(item: ConfirmBoxItem): boolean {
  if (item.kind === "permit") return true;
  return item.judgment === true;
}

/**
 * 印の無い旧形式の判断項目(判断印の導入前に投函された「選択肢つき」の行)。
 * 判断としては扱わない(許可リスト方式)が、`legacy` を指定した時だけ判断タブで見られる。
 */
export function isLegacyOptionItem(item: ConfirmBoxItem): boolean {
  return item.kind !== "permit" && item.judgment !== true && item.options.length > 0;
}

/**
 * 判断タブに並べる行。`ConfirmBoxView` の `visible` は必ずこれを通す(画面側で絞り込みを書き直さない。
 * 2026-10-22、判断タブが種別で絞っておらず通知が二重表示されたため、絞り込みをここで1本にした)。
 * 既定では判断印のある項目だけ。`legacy: true` の時だけ旧形式(`isLegacyOptionItem`)も加える。
 */
export function judgmentTabRows(
  items: readonly ConfirmBoxItem[],
  opts: {
    showDone: boolean;
    prio: ConfirmBoxPriority | null;
    newestFirst: boolean;
    /** 印の無い旧形式(選択肢あり・`judgment` なし・permit でない)も並べる。既定は false。 */
    legacy?: boolean;
  },
): ConfirmBoxItem[] {
  const rows = items.filter(
    (i) =>
      (isJudgmentItem(i) || (opts.legacy === true && isLegacyOptionItem(i))) &&
      // 中身の無い箱の判断行は並べない(件数側もこの関数を通すのでバッジからも消える)。
      // 判断の分類(`isJudgmentItem`)自体は変えないので、通知タブへ移って既読で閉じられることはない。
      hasCardContent(i) &&
      // 既定は **open だけ**(承認済み・既読を出さない)。`showDone` の時だけ決定済みも並べる。
      // 判断かどうかは上の条件(`isJudgmentItem` / 旧形式)が判定済みなので、ここは state だけを見る
      // (旧形式は `judgment` 印を持たないため、`isJudgmentOpen` を掛けると `legacy: true` でも出なくなる)。
      (opts.showDone || isOpenState(i)) &&
      (opts.prio === null || i.priority === opts.prio),
  );
  const ordered = opts.newestFirst ? [...rows].sort((a, b) => b.ts - a.ts) : rows;
  if (!opts.showDone) return ordered;
  // 決定済みも出すときは、未決定を上に置き、決定済みは決めた時刻の新しい順(最新が上)に下へ並べる。
  const open = ordered.filter((i) => i.state !== "approved");
  const done = ordered
    .filter((i) => i.state === "approved")
    .sort((a, b) => (b.decidedAt ?? b.ts) - (a.decidedAt ?? a.ts));
  return [...open, ...done];
}

/**
 * バッジと一覧が同じ数になるための行。**判断タブの既定の絞り込みと同じ関数**を通す
 * (2026-11-21 ユーザー「バッジ1つだけど、中見ると4件」。数える側と並べる側を別々に書いたのが原因)。
 * 既定 (決定済みを出さない・優先度で絞らない・旧形式を出さない) の一覧そのもの。
 */
export function judgmentBadgeRows(items: readonly ConfirmBoxItem[]): ConfirmBoxItem[] {
  return judgmentTabRows(items, {
    showDone: false,
    prio: null,
    newestFirst: false,
    legacy: false,
  });
}

/** 確認箱のバッジの数 = 判断タブの既定の一覧に出るカードの数。 */
export function judgmentBadgeCount(items: readonly ConfirmBoxItem[]): number {
  return judgmentBadgeRows(items).length;
}

/**
 * 確認箱の open 件数。**バッジと同じ** `judgmentBadgeCount` を返す(旧: 判断窓口の N)。
 * 一覧の行数と食い違わせないため、数える側はこの1本だけを使う。
 * 判断窓口がいま出せる件数(N)は `countJudgmentCounted`(`shared/judgment-open.ts`)で別に持つ。
 */
export function countOpen(items: readonly ConfirmBoxItem[]): number {
  return judgmentBadgeCount(items);
}

/** 子スレの完了まとめを投函する側の source(書き手は `child_thread_registry.py` の `SOURCE`)。 */
export const CHILD_THREAD_REPORT_SOURCE = "child_thread_report";

/**
 * 通知タブに流す項目。判断タブの補集合(判断でないもの)から、専用タブを持つ出所を除く。
 * 家族報告はバグ報告タブ、子スレの完了まとめは子スレ完了報告タブが受け持つ
 * (同じ内容を2箇所に出さない)。
 *
 * **印の無い旧形式の選択肢つき項目(`isLegacyOptionItem`)は通知タブに出さない**。
 * 出せば選択肢つきのお知らせが「判断」に見えるため(元の混入と同じ誤読)。
 * 旧形式は判断タブの「印なし(旧形式)」フィルタでのみ見られる。
 */
export const NOTIFICATION_EXCLUDED_SOURCES: readonly string[] = [
  "topos_feedback",
  CHILD_THREAD_REPORT_SOURCE,
];

export function isNotificationItem(item: ConfirmBoxItem): boolean {
  if (isJudgmentItem(item) || isLegacyOptionItem(item)) return false;
  return !NOTIFICATION_EXCLUDED_SOURCES.includes(item.source);
}

/** 通知タブの未読(緊急かどうかを問わない)。タブ内の見出し用で、バッジには使わない。 */
export function countUnreadNotifications(items: readonly ConfirmBoxItem[]): number {
  return items.filter((i) => isNotificationItem(i) && i.state === "new").length;
}

/**
 * 通知タブのバッジ=**緊急かつ未読**だけ(2026-10-26 ユーザー指示「バッジは緊急の件数だけ」)。
 * 通常の通知はバッジに数えない。0 のときは呼び出し側が非表示にする。
 */
export function countUrgentUnreadNotifications(items: readonly ConfirmBoxItem[]): number {
  return items.filter((i) => isNotificationItem(i) && i.state === "new" && i.urgency === "urgent")
    .length;
}

/**
 * 通知タブに並べる行。**緊急(urgency=urgent)を先**に、その後は新しい順。
 *
 * 判断タブから通知を外した結果、デーモン停止などの緊急通知はこのタブにしか出なくなった。
 * 時刻順だけだと新しい雑多な通知の下に埋もれるので、緊急だけ先頭へ寄せる
 * (`priority` は並び順の軸だが、通知は `blocking` を持たないことが多く当てにならない)。
 */
export function notificationTabRows(
  items: readonly ConfirmBoxItem[],
  showRead: boolean,
): ConfirmBoxItem[] {
  return items
    .filter((i) => isNotificationItem(i) && (showRead || i.state === "new"))
    .sort((a, b) => {
      const au = a.urgency === "urgent" ? 0 : 1;
      const bu = b.urgency === "urgent" ? 0 : 1;
      return au !== bu ? au - bu : b.ts - a.ts;
    });
}

// ---------------------------------------------------------------- RPC: 窓口Bの指示の一覧

/**
 * 窓口Bのスレの右側に出す「ぼくの指示がいまどうなっているか」。
 *
 * 組み立ては Python 1か所(`antigravity/utils/window_b_instruction_panel.py`)に任せる。あちらが
 * 受信箱・依頼台帳・子スレ登録簿・確認箱の判断ノート・返事の追跡を突き合わせ、こちらは形の写しだけを持つ
 * (状態の決め方を TS 側へ書き写すと、数える側と選ぶ側がずれる。確認箱のバッジで起きた失敗と同じ)。
 * **読み取り専用**: この画面から台帳・受信箱は書き換えない。
 *
 * 状態の語は**閉じた列挙にしない**(`z.string()`)。RPC の出力は zod で検査されるので、Python 側に語を
 * 1つ足しただけで列挙が合わなくなると、一覧全体が「読めません」になる。知らない語は画面が橙で出す。
 */
export const WINDOW_B_KIND = {
  /** 確認箱に判断が投函されている。 */
  judgment: "判断待ち(確認箱)",
  /** 振った子スレだけが待っていて、確認箱には無い(投函漏れ)。 */
  childJudging: "判断待ち(確認箱に未投函)",
  working: "作業中",
  accepted: "受付済み",
  noReply: "返事なし",
  /** 完了済みだが窓口Bへの完了報告がまだ(完了ではないので隠さず、件数にも数える)。 */
  reportPending: "完了報告待ち",
  done: "完了",
  unledgered: "未登録",
  unknown: "届いたか不明",
} as const;

/**
 * 仕事単位の行の状態(2026-11-09)。1行=1つの仕事(依頼ID・担当スレ)。
 * 画面の並び(止まっている → ユーザー待ち → 進行中)と、済みの折りたたみに使う。
 * 語を閉じた列挙にしないのは状態の語と同じ理由(知らない語は橙で出す)。
 */
export const WINDOW_B_JOB_STATE = {
  stalled: "stalled",
  waiting: "waiting",
  working: "working",
  done: "done",
} as const;

export const windowBInstructionsRpc = defineRpc({
  name: "topos.windowb.instructions",
  input: z.object({
    /** 1回に返す件数の上限(0 は全部。既定40)。 */
    limit: z.number().int().min(0).max(500).default(40),
  }),
  output: z.object({
    generatedAt: z.number(),
    ledgerUpdatedAt: z.number(),
    total: z.number().int(),
    items: z.array(
      z.object({
        key: z.string(),
        at: z.number(),
        atText: z.string(),
        /** ユーザーの発言の逐語(カードを押すと開く)。 */
        text: z.string(),
        /** カードに出す1行。要約(brief)があればそれ、無ければ逐語の先頭。 */
        title: z.string(),
        /** 台帳の全項目に付いた1行要約。1つでも欠けていれば null(古いサーバは欄ごと無い)。 */
        brief: z.string().nullable().optional(),
        assignees: z.array(
          z.object({ id: z.string(), title: z.string(), status: z.string().nullable().optional() }),
        ),
        assigneeText: z.string(),
        kind: z.string(),
        /** 平易な段階名(受け付けた / 作業中 / 本番に出た / ユーザー確認待ち / 完了)。古いサーバは欄ごと無い(状態の語で出す)。 */
        stage: z.string().optional(),
        /** 最後に動いた時刻(epoch秒)と表示用の文字。古いサーバは欄ごと無い。 */
        lastAt: z.number().optional(),
        lastText: z.string().optional(),
        /** 進行中なのに長く動きがない(目立たせる)。 */
        stalled: z.boolean().optional(),
        detail: z.string(),
        /** 赤にしてよい理由(no_reply=10分返事なし / unassigned=1時間担当未定)。 */
        alert: z.enum(["no_reply", "unassigned"]).nullable(),
        alertReason: z.string(),
        /** 橙(赤ではない)。unledgered=台帳に載っていない / unposted=確認箱に未投函。 */
        warn: z.enum(["unledgered", "unposted"]).nullable(),
        items: z.number().int(),
        /**
         * 項目ごとの振り先と進み具合(旧タスク台帳の1行ぶん。2026-10-30 指示一覧へ一本化)。
         * 古いサーバは欄ごと無い(画面は出さないだけ)。
         */
        routes: z
          .array(
            z.object({
              no: z.number().int(),
              summary: z.string(),
              /** 振り先の種別。子スレ / 代理決定 / 投函 / 説明のみ / 空=まだ振っていない。 */
              dest: z.string(),
              /** 子スレなら題名、それ以外は理由。 */
              assignee: z.string(),
              /** 子スレ登録簿の自己申告の状態。登録簿に居なければ null。 */
              childStatus: z.string().nullable(),
              /** 依頼台帳の状態(未割当 / 割当済 / 完了)。 */
              status: z.string(),
              done: z.boolean(),
            }),
          )
          .optional(),
      }),
    ),
    /**
     * 仕事単位の行(2026-11-09)。1行=1つの仕事(依頼ID・担当スレ)。同じ子スレに振られた複数の指示
     * (あとから足した補足)は children に束ねる。古いサーバは欄ごと無い(画面は items を従来どおり出す)。
     * 済み(state=done)は一覧の下に折りたたむ。
     */
    jobs: z
      .array(
        z.object({
          key: z.string(),
          /** stalled / waiting / working / done。知らない語は橙で出す。 */
          state: z.string(),
          /** 画面に出す状態の語(止まっている / ユーザー待ち / 進行中 / 済み)。 */
          stateText: z.string(),
          title: z.string(),
          /** 先頭(親)の指示の時刻。古い台帳の行で欠けることがあるので任意。 */
          at: z.number().optional(),
          atText: z.string().optional(),
          lastAt: z.number().optional(),
          lastText: z.string().optional(),
          stalled: z.boolean().optional(),
          /** 止まっている理由(担当なし / 6時間以上動きが無い / 完了確認なし)。 */
          stalledReason: z.string().optional(),
          /** 指示からの経過(「1時間5分」)。進行中・止まっている行だけ入る(2026-11-10)。 */
          elapsedText: z.string().optional(),
          /** 指示(宣言した見込みがあればその見込み)から1時間を超えて進行中か。 */
          overdue: z.boolean().optional(),
          /** 1時間を超えた行に添える「遅れの理由1行と見込み」。 */
          delayText: z.string().optional(),
          alert: z.enum(["no_reply", "unassigned"]).nullable(),
          alertReason: z.string(),
          warn: z.enum(["unledgered", "unposted"]).nullable(),
          assignees: z.array(
            z.object({
              id: z.string(),
              title: z.string(),
              status: z.string().nullable().optional(),
            }),
          ),
          assigneeText: z.string(),
          /** この仕事に束ねた指示の数(1なら補足なし)。 */
          count: z.number().int(),
          /** 完了報告の成果コミットが main の祖先にあることを確かめたか。 */
          doneVerified: z.boolean().optional(),
          /** 束ねた指示(逐語)。押すと開く。 */
          children: z.array(
            z.object({
              key: z.string(),
              /** 同じ鍵の items と同じ値で、送らなかった欄(`shared/windowb-compact.ts` で戻す)。 */
              same: z.array(z.string()).optional(),
              at: z.number().optional(),
              atText: z.string().optional(),
              text: z.string().optional(),
              title: z.string(),
              kind: z.string().optional(),
              stage: z.string().optional(),
              /** この指示1件の状態(止まっている / ユーザー待ち / 進行中 / 済み)。 */
              jobState: z.string().optional(),
              detail: z.string().optional(),
              alert: z.enum(["no_reply", "unassigned"]).nullable().optional(),
            }),
          ),
        }),
      )
      .optional(),
    /** 仕事の件数と状態の内訳(済みは jobsDone)。 */
    jobTotal: z.number().int().optional(),
    jobCounts: z.record(z.string(), z.number()).optional(),
    jobsDone: z.number().int().optional(),
    counts: z.record(z.string(), z.number()),
    alerts: z.number().int(),
    warns: z.number().int(),
    /** 止まっている(進行中で長く動きがない)件数。 */
    stalled: z.number().int().optional(),
    /** 自動送信・スレ間の連絡として一覧から隠した件(記録は消さない)。 */
    hiddenAuto: z
      .object({
        count: z.number().int(),
        items: z.array(z.object({ key: z.string(), title: z.string(), reason: z.string() })),
      })
      .optional(),
    /** 読み出せなかった台帳などの知らせ(空を「大丈夫」と読ませない)。 */
    notices: z.array(z.string()),
  }),
});
export type WindowBInstructionsOutput = z.infer<typeof windowBInstructionsRpc.output>;

/** 窓口(旧窓口B)のスレIDの解決。ID は直書きせずサーバーが役の登録を読む(画面の入口だけ)。 */
export const windowBAgentRpc = defineRpc({
  name: "topos.windowb.agent",
  input: z.object({}),
  output: z.object({
    // 候補ID(Python と同じ順: windows/B.id → fable_window.id)。選ぶのはクライアントが
    // 「一覧に居てアーカイブされていない最初の1つ」だけ。読めなければ空配列。
    candidateIds: z.array(z.string()),
    reason: z.enum(["ok", "no_registration", "empty_or_broken"]),
    source: z.string(),
    message: z.string(),
  }),
});
export type WindowBAgentOutput = z.infer<typeof windowBAgentRpc.output>;
export type WindowBInstruction = WindowBInstructionsOutput["items"][number];

// ---------------------------------------------------------------- 子スレの起動先(2026-11-24 ui-62740be966)

/**
 * 読み書きの正本は Python 1本(`scripts/child_provider_mode.py`)。ここはその JSON の写しで、
 * 画面は `show`/`set` の結果をそのまま描く(文言は server 側で `shared/spawn-provider.ts` が作る)。
 */
export const spawnProviderShowRpc = defineRpc({
  name: "topos.spawn-provider.show",
  input: z.object({}),
  output: z.object({
    ok: z.boolean(),
    /** 1行目(「子スレ: Claude(Sonnet 5.5)」)。読めなければ「子スレ: 読めない」。 */
    line: z.string(),
    /** 2行目(依頼の種類によっては別の先で立つとき)。 */
    ui_line: z.string().nullable(),
    /** 2グループ行目(「出口レビュー+日時点検: …」)。無ければ null。 */
    review_line: z.string().nullable(),
    /** 日時点検を切り替える候補(出口レビューは安全網で Opus 固定のため候補にしない)。 */
    review_candidates: z.array(
      z.object({
        name: z.string(),
        label: z.string(),
        detail: z.string(),
        current: z.boolean(),
        option_text: z.string(),
      }),
    ),
    candidates: z.array(
      z.object({
        name: z.string(),
        label: z.string(),
        detail: z.string(),
        metered: z.boolean(),
        current: z.boolean(),
        /** 候補の行の文(server が作る。画面は描くだけ)。 */
        option_text: z.string(),
      }),
    ),
    /** 走行中の子スレが実際に何で立っているか(文は python が作る)。mismatch は設定と違う先の本数。 */
    running: z.object({ line: z.string(), mismatch: z.number().int() }).optional(),
    /** 子スレ全体停止・Qwen4(8897)の死活の行(文は python が作る)。alert が真なら赤字で目立たせる。 */
    status: z.object({ line: z.string(), alert: z.boolean() }).optional(),
    /** 出口レビューが一括処理(Batch)か定額(サブスク)かの行(文は python が作る)。 */
    review_billing_line: z.string().optional(),
    /** 日時点検が一括処理(Batch)か定額(サブスク)かの行(文は python が作る)。 */
    daily_billing_line: z.string().optional(),
    /** 出口レビューがいま Batch かサブスクか(切替候補の ✓ 用)。読めなければ欠落。 */
    review_billing_current: z.enum(["batch", "subscription"]).nullable().optional(),
    /** 日時点検がいま Batch かサブスクか。読めなければ欠落。 */
    daily_billing_current: z.enum(["batch", "subscription"]).nullable().optional(),
    /** 出口レビューの課金切替の候補(server が作る)。Batch は従量(metered=true)で画面が2度押しで確かめる。 */
    review_billing_candidates: z
      .array(
        z.object({
          name: z.string(),
          label: z.string(),
          detail: z.string(),
          metered: z.boolean(),
          current: z.boolean(),
          option_text: z.string(),
        }),
      )
      .optional(),
    /** 日時点検の課金切替の候補(server が作る)。 */
    daily_billing_candidates: z
      .array(
        z.object({
          name: z.string(),
          label: z.string(),
          detail: z.string(),
          metered: z.boolean(),
          current: z.boolean(),
          option_text: z.string(),
        }),
      )
      .optional(),
    /** 読めなかった理由。 */
    error: z.string().optional(),
  }),
});

/** 既定の起動先を切り替える。code: 0=切り替わった / 2=受け付けない / 3=書いたが実際の起動先と食い違う。 */
export const spawnProviderSetRpc = defineRpc({
  name: "topos.spawn-provider.set",
  input: z.object({
    name: z.string().min(1).max(64),
    /** 従量課金へ変えることを画面で一度確かめた印。 */
    confirm_metered: z.boolean().default(false),
  }),
  output: z.object({
    ok: z.boolean(),
    code: z.number().int(),
    tone: z.enum(["ok", "error"]),
    /** 画面へ出す文(成功なら「子スレ: …」、失敗なら理由)。 */
    message: z.string(),
    /** 従量なので確かめが要る(もう一度押す)。 */
    needs_confirm: z.boolean().optional(),
    /** 切り替えた後の姿(あれば画面はこれをそのまま出す)。 */
    show: spawnProviderShowRpc.output.optional(),
  }),
});

/** 日時点検の担当だけを切り替える。出口レビュー(安全網ロール)は変えない。 */
export const spawnProviderReviewSetRpc = defineRpc({
  name: "topos.spawn-provider.review-set",
  input: z.object({
    name: z.string().min(1).max(64),
  }),
  output: spawnProviderSetRpc.output,
});

/** 出口レビュー/日時点検を Batch(一括処理)かサブスク(定額)かへ切り替える(正本は credit_floor.json)。 */
export const spawnProviderBillingSetRpc = defineRpc({
  name: "topos.spawn-provider.billing-set",
  input: z.object({
    target: z.enum(["review", "daily"]),
    name: z.enum(["batch", "subscription"]),
  }),
  output: spawnProviderSetRpc.output,
});

export interface SpawnProviderNowOut {
  candidate?: string | null;
  provider?: string | null;
  model?: string | null;
  thinking?: string | null;
  reason?: string | null;
  fallback?: boolean | null;
  allowed?: boolean | null;
}
export type SpawnProviderCandidateOut = z.infer<
  typeof spawnProviderShowRpc.output
>["candidates"][number];
export type SpawnProviderShowOut = z.infer<typeof spawnProviderShowRpc.output>;
export type SpawnProviderSetOut = z.infer<typeof spawnProviderSetRpc.output>;
export type SpawnProviderReviewSetOut = z.infer<typeof spawnProviderReviewSetRpc.output>;
export type SpawnProviderBillingSetOut = z.infer<typeof spawnProviderBillingSetRpc.output>;
