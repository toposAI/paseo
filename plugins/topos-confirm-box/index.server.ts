/**
 * 統合確認箱のサーバー側(デーモン内サブプロセスで動く)。
 *
 * やること:
 * - `topos.confirmbox.list`   … Topos の箱 + 中間形式 + Paseo の承認待ちを1つにして返す
 * - `topos.confirmbox.decide` … ユーザーの選択を `pending_user_decisions.jsonl` へ追記
 * - `topos.confirmbox.permit` … Paseo の承認待ちに答える(許可/拒否・質問への回答)
 *
 * **読み取りはファイル直読み**。既存のサーバー側確認箱(`/api/confirm-box/*`)は通さない
 * (HTTPのポートと認証が要るうえ、同じディレクトリを別経路で読む意味が無い)。
 */
import { sendErrorNotice } from "./shared/send-error.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PaseoAgentHandle, PaseoApi } from "@getpaseo/client";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  CHILD_THREAD_REPORT_SOURCE,
  KIND_LABEL,
  boxSignalRpc,
  compareConfirmBoxItems,
  confirmBoxAckAllRpc,
  confirmBoxAckRpc,
  confirmBoxCountRpc,
  confirmBoxDecideRpc,
  confirmBoxUndoRpc,
  confirmBoxListRpc,
  confirmBoxImageRpc,
  confirmBoxPermitRpc,
  cardChatListRpc,
  coordinatorTargetRpc,
  cardChatAskRpc,
  cardChatCancelRpc,
  cardChatEnqueueRpc,
  cardChatSilentSendRpc,
  cardChatSayRpc,
  cardChatSeenRpc,
  reportsAckAllRpc,
  reportsCommentRpc,
  reportsImageRpc,
  feedbackScreenshotRpc,
  reportsListRpc,
  reportsOpenRpc,
  countUrgentUnreadNotifications,
  isNotificationItem,
  judgmentBadgeRows,
  priorityArchiveRpc,
  priorityDetailRpc,
  priorityListRpc,
  priorityMoveRpc,
  prioritySayRpc,
  priorityStandingRpc,
  walltalkRetiredRpc,
  windowBInstructionsRpc,
  windowBAgentRpc,
  spawnProviderShowRpc,
  spawnProviderBillingSetRpc,
  spawnProviderReviewSetRpc,
  spawnProviderSetRpc,
  REJECT_CHOICE,
} from "./shared/contract.js";
import { appendAck } from "./server/ack.js";
import {
  imageCommentsClearRpc,
  imageCommentsDropRpc,
  imageCommentsGetRpc,
  imageCommentsSetRpc,
} from "./shared/image-comments.js";
import {
  clearSentImageComments,
  dropImageComments,
  listImageComments,
  setImageComment,
} from "./server/image-comments.js";
import {
  readPositionEnableRpc,
  readPositionGetRpc,
  readPositionSetRpc,
} from "./shared/read-position.js";
import {
  getPosition,
  setEnabled as setReadPositionEnabled,
  setPosition,
} from "./server/read-position.js";
import {
  sharedProjectPostRpc,
  sharedProjectReadRpc,
  sharedProjectThreadRpc,
  sharedProjectsListRpc,
} from "./shared/shared-projects.js";
import {
  sharedProjectAiPollRpc,
  sharedProjectAiStartRpc,
  sharedProjectApiRpc,
} from "./shared/shared-projects-api.js";
import { createAiJobs, createPaseoGenerator } from "./server/shared-projects-ai.js";
import {
  callApi,
  fetchThread,
  listProjects,
  markRead,
  postMessage,
} from "./server/shared-projects.js";
import { feedbackReportsListRpc, countOpenReports } from "./shared/feedback.js";
import { readFeedbackReports, resolveFeedbackDirs } from "./server/feedback.js";
import { readItemImage } from "./server/item-images.js";
import { readFeedbackScreenshot } from "./server/feedback-screenshot.js";
import { loadProgressContext } from "./server/feedback-progress.js";
import type { ConfirmBoxItem, ConfirmBoxSourceStatus } from "./shared/contract.js";
import {
  commentOnReport,
  countUnreadReports,
  listReports,
  markAllReportsRead,
  markReportRead,
  readReportBody,
  readReportImage,
  readReportRows,
} from "./server/reports.js";
import { DONE_COMMENTED_REASON, DONE_REASON } from "./shared/deferred-close.js";
import { appendDecision, appendUndo, readConfirmBox, resolveConfirmBoxDir } from "./server/box.js";
import { completedReportUrls } from "./shared/card-report.js";
import {
  VAULT_KEY_PREFIX,
  answerClaimingNote,
  answerVaultDecision,
  applyVaultSource,
  bundleNotifications,
  keepsBoxRow,
  readVaultDecisions,
  readVaultDecisionsAsync,
  reopenVaultDecision,
  vaultSourceEnabled,
} from "./server/vault-decisions.js";
import {
  cachedPresentableCounter,
  computeBadge,
  resolveBadgeCounter,
} from "./server/presentable-count.js";
import { cachedWindowBRunner, resolveWindowBRunner } from "./server/windowb-instructions.js";
import { resolveWindowBAgentCandidates, windowBOpenErrorText } from "./server/windowb-agent.js";
import { fileStamp, stampedCache } from "./server/stamped-cache.js";
import { collectSources } from "./server/stamp-sources.js";
import { compactInstructionJobs } from "./shared/windowb-compact.js";
import {
  cachedSpawnProviderReader,
  resolveSpawnProviderBillingSetter,
  resolveSpawnProviderReader,
  resolveSpawnProviderReviewSetter,
  resolveSpawnProviderSetter,
} from "./server/spawn-provider.js";
import { isRetiredWalltalk } from "./server/walltalk-retired.js";
import {
  childThreadsArchiveRpc,
  childThreadsListRpc,
  childThreadsPinRpc,
  childThreadsSideRpc,
  childThreadsSetOrderRpc,
} from "./shared/child-threads.js";
import type { ThreadAccess } from "./shared/child-threads.js";
import {
  applyChildThreadOrder,
  childThreadPinsReadError,
  readChildThreadOrder,
  readChildThreadPins,
  readArchivedChildThreadIds,
  readKnownChildThreadIds,
  readChildThreads,
  writeChildThreadOrder,
  writeChildThreadPin,
} from "./server/child-threads.js";
import {
  adoptOrphans,
  coordinatorRows,
  dropDeadCoordinators,
  markCoordinators,
  markOpenableParents,
  readCoordinatorIds,
  readFallbackCoordinatorIds,
  readRetiredCoordinatorIds,
} from "./server/coordinator-threads.js";
import {
  applyThreadAccess,
  listLiveWorkspaceIds,
  threadAccessById,
} from "./server/thread-liveness.js";
import { listAllAgents } from "./server/agent-pages.js";
import { createArchivedPageCache } from "./server/archived-page-cache.js";
import {
  applyOpenCards,
  applyStateDots,
  cardReadOf,
  dropStoppedDoneHeadings,
  liveStatusById,
  stateDotsById,
} from "./server/agent-state-dots.js";
import { afterTimeout, gateStampWork, withTimeout } from "./server/collect-timeout.js";
import { writeSidebarSnapshot } from "./server/sidebar-snapshot.js";
import {
  dropFinishedClosedRows,
  hoistRowsToTop,
  promoteCoreRows,
  readCoreWindowIds,
  readSidebarHiddenIds,
  readSidebarTopAgentIds,
  standbyForCoreClosed,
} from "./server/closed-rows.js";
import { applyWindowUnread, readWindowId } from "./server/window-unread.js";
import {
  applyAuxGroup,
  readChildThreadSides,
  markOneThread,
  readOneThreadIds,
  writeChildThreadSide,
} from "./server/child-sides.js";
import { mergeUnregisteredThreads } from "./server/unregistered-threads.js";
import type { ListedAgentLike } from "./server/unregistered-threads.js";
import { WORKSPACE_SCAN_LIMIT, decideWorkspaceArchive } from "./server/workspace-membership.js";
import type { WorkspaceArchiveDecision } from "./server/workspace-membership.js";
import {
  chooseConceptModel,
  moveConceptNoteRpc,
  notesSidebarRpc,
  openConceptThreadRpc,
} from "./shared/notes.js";
import { readNoteRpc, resolveNoteLinkRpc, saveNoteRpc } from "./shared/note-view.js";
import { saveVaultNote } from "./server/note-edit.js";
import { HISTORY_OFF_MESSAGE, historyEnabled } from "./server/note-history.js";
import { readVaultNote, resolveVaultLink } from "./server/note-view.js";
import type {
  ConceptModelOption,
  MoveConceptNoteOutput,
  OpenConceptThreadOutput,
} from "./shared/notes.js";
import {
  frontmatterToNote,
  parseFrontmatter,
  readNoteHead,
  readSidebarNotes,
  readSidebarNotesAsync,
  type SidebarNotesResult,
  resolveConceptPlan,
  resolveThreadId,
  resolveVaultDir,
  threadIdFromBlockList,
} from "./server/notes.js";
import {
  assertWritableConceptNote,
  canRecordThread,
  conflictRedirect,
  moveConceptNote,
  readHead,
  readThreadKey,
  recordConceptThread,
} from "./server/note-thread.js";
import {
  askFromPane,
  boxRows,
  cancelFromPane,
  cardChatMarks,
  cardHasCommentOrRedoReply,
  cardReplyMarks,
  cardReplyMarksForAll,
  countAwaitingReply,
  cardExists,
  forwardHiddenQuestion,
  hiddenReplacement,
  markQueuedFromPane,
  markSeen,
  panePending,
  readCardChat,
  sayToCard,
} from "./server/cardchat.js";
import {
  archiveProject,
  buildPriorityDetail,
  countRunning,
  readMembershipRow,
  findProject,
  markStanding,
  moveProject,
  readLedger,
  readOpenQuestions,
  readReplies,
  sayToLedger,
  splitArchived,
  type DetailThread,
  resolveLiveThreads,
} from "./server/priority.js";
import { readBundleField, resolveBundleRunner } from "./server/bundle-progress.js";
import type { PriorityProject } from "./shared/contract.js";
import {
  answerlessAllowBlocked,
  permitQuestions,
  permitResponse,
  permitsToItems,
  questionResponse,
} from "./server/permits.js";
import type { PermitAgentLike } from "./server/permits.js";
import {
  cachedPermitRouter,
  filterCoordinatorPermits,
  resolvePermitRouter,
  type PermitAgentInput,
  type PermitHideResult,
} from "./server/permit-route.js";
import { isUiFinalCheck } from "./shared/ui-final-check.js";
import {
  answerCard,
  enqueueFromPane,
  silentSendFromPane,
  holdCard,
  judgmentStateDir,
  readRowState,
  resolveJudgmentCli,
  showNext,
  startAutoAsk,
  type ShowDeps,
} from "./server/card-direct.js";
import {
  cardDirectAnswerRpc,
  cardDirectHoldRpc,
  cardDirectShowRpc,
  cardDirectStateRpc,
} from "./shared/card-direct.js";

/**
 * 優先順位の「動」の印と中身の母集合。登録簿(`child_threads.json`)だけでなく、サイドバーと同じ
 * Paseo の実機の一覧(`paseo ls` 相当)を重ねる。登録簿だけで数えると、孫スレや人が直接建てたスレが
 * 画面に出ず、データ側の注記(`paseo ls` から数える)と本数がずれる(2026-11-02 指摘9)。
 * 登録簿が読めなくても一覧で足りる。両方読めなければ空(アーカイブは止めない=確認を出さないだけ)。
 */
async function readLiveThreads(
  ctx: { paseo: { agents: Parameters<typeof listAllAgents>[0] } },
  dir: string,
): Promise<DetailThread[]> {
  let registry: DetailThread[] = [];
  try {
    registry = readChildThreads(dir).map((t) => ({
      agentId: t.agentId,
      title: t.title,
      status: t.status,
      machineState: t.machineState,
    }));
  } catch {
    registry = [];
  }
  try {
    const listed = await listAllAgents(ctx.paseo.agents);
    return resolveLiveThreads(registry, listed.agents);
  } catch {
    return resolveLiveThreads(registry, null); // 一覧を引けない: 登録簿の自己申告だけで数える従来の動き
  }
}

function notifyNote(dest: string | null, notified: boolean): string {
  if (!dest) return "・投函元が分からず知らせていません";
  return notified ? "・投函元へ知らせました" : "・投函元への知らせは届きませんでした";
}

export default function contribute(server: PluginServerContext) {
  const readArchivedPage = createArchivedPageCache();
  // 自動出題(モデルを呼ばない)。**最初にハンドラが呼ばれた時点**で始める: プラグインのサーバーは
  // `contribute` の時点では PaseoApi を持たず、行の貼り先(スレ)も画面が開いて読み込まれるまで
  // 触れないため。デーモン再起動後は判断カードの行が1本も無く、行の画面(CardDirectRow)も
  // マウントされないので、行に紐づく RPC は来ない。画面が開いている間ずっと定期的に呼ばれる
  // `confirmBoxCountRpc` のハンドラでも始めて、行が無い状態からでも出題が始まるようにする。
  let autoAsk: ReturnType<typeof startAutoAsk> | null = null;
  let disposed = false;
  const ensureAutoAsk = (paseo: PaseoApi): void => {
    // 片付け後に遅れて届いた呼び出しで、誰も止めない見回りを立てない
    if (disposed || autoAsk) return;
    // CLI が見つからないうちは始めない(見つかるまで次の呼び出しで再試行する)
    const cli = resolveJudgmentCli();
    if (!cli) return;
    autoAsk = startAutoAsk({ paseo, cli, stateDir: judgmentStateDir() });
  };

  // 判断カードを機械がそのまま画面へ出す試作(2026-11-01)。判断の中身は Python 1か所に任せ、
  // ここは「貼る」「押された回答を渡す」だけ。本文はモデルの返答に載せない。
  const cardDirectDeps = (paseo: PaseoApi): ShowDeps => {
    ensureAutoAsk(paseo);
    return { paseo, cli: resolveJudgmentCli(), stateDir: judgmentStateDir() };
  };

  server.handle(cardDirectShowRpc, async (input, ctx) =>
    showNext(cardDirectDeps(ctx.paseo), input.agentId, input.window),
  );

  server.handle(cardDirectAnswerRpc, async (input, ctx) =>
    answerCard(cardDirectDeps(ctx.paseo), {
      agentId: input.agentId,
      cardId: input.cardId,
      choiceId: input.choiceId,
      answer: input.answer,
      shownAt: input.shownAt,
    }).finally(() => invalidateCollect()),
  );

  // 「保留」= 記録せず手放して次の1問へ(2026-11-01 壁打ち4)
  server.handle(cardDirectHoldRpc, async (input, ctx) =>
    holdCard(cardDirectDeps(ctx.paseo), {
      agentId: input.agentId,
      cardId: input.cardId,
      shownAt: input.shownAt,
    }).finally(() => invalidateCollect()),
  );

  server.handle(cardDirectStateRpc, async (_input, ctx) => {
    // 画面が見るたびに、自動出題がまだ始まっていなければ始める(再起動後はここが起点)
    ensureAutoAsk(ctx.paseo);
    const state = readRowState(judgmentStateDir());
    return {
      paused: fs.existsSync(path.join(judgmentStateDir(), "PAUSED.json")),
      agents: Object.fromEntries(
        Object.entries(state.agents).map(([id, row]) => [
          id,
          {
            cardId: row.cardId,
            shownAt: row.shownAt,
            answered: Object.keys(row.answered),
            retired: row.retired ?? [],
          },
        ]),
      ),
    };
  });

  async function collect(listed: { entries: { agent: PermitAgentLike }[] } | Error) {
    const dir = resolveConfirmBoxDir();
    const read = readConfirmBox(dir);
    const { dir: readDir } = read;
    let items = read.items;
    const sources = [...read.sources];
    // Vault の判断ノートを読めなかったか(`sources` の ok は一部のノートだけ読めない場合も偽になるので、別に持つ)。
    let vaultUnreadable = false;
    // --- 判断項目の出所は Vault の判断ノートに一本化する(箱側の旧 judgment 行は隠すだけ)
    if (vaultSourceEnabled()) {
      const vault = await readVaultDecisionsAsync();
      vaultUnreadable = vault.error !== null;
      items = applyVaultSource(
        items,
        vault.items,
        vault.error !== null,
        vault.claimedKeys,
        vault.claimedBy,
      ).items;
      // 決定済みの判断ノート(state approved)。「決定済みも表示」と「戻す」の対象。
      items = [...items, ...vault.decided];
      const skippedNote = vault.skipped.length
        ? `(読めず${vault.skipped.length}件: ${vault.skipped
            .slice(0, 3)
            .map((k) => `${k.name}=${k.reason}`)
            .join("、")})`
        : "";
      sources.push({
        id: "pending",
        label: "Vault判断ノート",
        ok: vault.error === null && vault.skipped.length === 0,
        detail:
          vault.error ??
          `${vault.dir}${skippedNote}${vault.waiting ? `(材料待ち${vault.waiting}件は判断タブに出さない)` : ""}`,
        count: vault.items.length,
      });
    }
    items = bundleNotifications(items, isNotificationItem);

    // --- Paseo の承認待ち(実行時に引く)
    let permitItems: ConfirmBoxItem[] = [];
    let permitOk = true;
    let permitDetail = "";
    try {
      if (listed instanceof Error) throw listed;
      const result = listed;
      permitItems = permitsToItems(result.entries.map((entry) => entry.agent));
      permitDetail = `エージェント ${result.entries.length} 件から実行時に取得`;
      // 総司令塔が決める承認待ちは箱に出さない(2026-11-21 ユーザー「ださないで総司令塔で判断して許可してよ」)。
      // 判定は Python 側1か所。隠すのは**その要求だけ**で、箱からの応答は受けない(決めるのは総司令塔)。
      const hidden = await hideToCoordinator(result.entries.map((entry) => entry.agent));
      if (hidden && hidden.size > 0) {
        const before = permitItems.length;
        permitItems = filterCoordinatorPermits(permitItems, hidden);
        permitDetail += `。総司令塔が決める ${before - permitItems.length} 件は箱に出さない(受け箱へ通知)`;
      }
    } catch (error) {
      permitOk = false;
      permitDetail = `取得できません: ${(error as Error).message}`;
    }
    const permitSource: ConfirmBoxSourceStatus = {
      id: "permit",
      label: KIND_LABEL.permit,
      ok: permitOk,
      detail: permitDetail,
      count: permitItems.length,
    };

    const all = [...items, ...permitItems].sort(compareConfirmBoxItems);
    // 返事待ち・未読の印は ask 台帳から作る(画面のメモリに持たない。再読み込み・絞り込み切替で消えない)。
    const now = Date.now();
    // 台帳が読めない項目は印を載せない(一覧そのものは返す)。印の計算で一覧を落とさない。
    const boxRowsForMarks = boxRows(dir);
    const ufcMarks: Record<string, ReturnType<typeof cardChatMarks>> = {};
    for (const item of all) {
      if (item.kind !== "box" || !isUiFinalCheck(item)) continue;
      try {
        ufcMarks[item.id] = cardChatMarks(
          dir,
          { id: item.id, key: item.key },
          now,
          boxRowsForMarks,
        );
      } catch {
        // 印なしで続ける(applyMarks は載っていない id を画面側の値のまま残す)
      }
    }
    // 通常カード(UFC以外)の返事待ち・未読。印が立つカードだけ載せる。
    // 台帳の走査は1回にまとめる(項目ごとに全行をなめると一覧の組み立てが塞がる)。
    const cardMarks: Record<string, { waiting: boolean; unread: boolean }> = {};
    try {
      const targets = all
        .filter((item) => !(isUiFinalCheck(item) && item.kind === "box"))
        .map((item) => ({ id: item.id, key: item.key }));
      for (const [id, m] of cardReplyMarksForAll(targets, now, boxRowsForMarks)) {
        if (m.waiting || m.unread) cardMarks[id] = m;
      }
    } catch (e) {
      // 印なしで続ける(従来は項目ごとに落としていたが、1回走査では全体で失敗するので記録だけ残す)
      console.warn(`[topos-confirm-box] 返事の印の計算に失敗: ${(e as Error).message}`);
    }
    return {
      items: all,
      sources: [...sources, permitSource],
      dir: readDir,
      generatedAt: now,
      ufcMarks,
      cardMarks,
      vaultUnreadable,
    };
  }

  type CollectResult = Awaited<ReturnType<typeof collect>>;
  // バッジの数字(窓口Aがいま出せる件数)は判断窓口の Python に聞く。読む元が変わらない限り起動しない
  const badgeCounter = cachedPresentableCounter(resolveBadgeCounter());
  // 指示の一覧。再起動後も前回の内容を先に出せるよう、結果は確認箱の状態フォルダの横に控える
  const windowBRunner = cachedWindowBRunner(resolveWindowBRunner(), {
    cacheDir: path.join(resolveConfirmBoxDir(), "paseo_cache"),
  });
  /**
   * `collect` の使い回し。一覧・件数・ack が別々に呼ぶ。時間ではなく、読むファイルと承認待ちの中身が
   * 変わったときに組み直す(期限切れなど時刻だけで変わる印は `COLLECT_MAX_AGE_MS` で追いつく)。
   * ack など書き込みの後は必ず捨てる。
   */
  const COLLECT_MAX_AGE_MS = 60_000;
  /** 承認待ちの一覧。指紋を作るときに引いた物を、そのまま組み立てに渡す。 */
  let listedAgents: { entries: { agent: PermitAgentLike }[] } | Error = { entries: [] };
  // 指紋の列挙(Vault 含む)が3秒で返らなければ「変わった」扱い。固まった列挙は終わるまで使い回す(積み上げない)。
  const stampGate = gateStampWork(
    () => fileStamp(collectSources(vaultSourceEnabled())),
    3_000,
    "stamp-timeout",
  );
  const collectStore = stampedCache<CollectResult>({
    stamp: async () => {
      const permits =
        listedAgents instanceof Error
          ? `error:${listedAgents.message}`
          : `${listedAgents.entries.length}:` +
            JSON.stringify(
              listedAgents.entries
                .map((e) => e.agent)
                .filter((a) => Array.isArray(a.pendingPermissions) && a.pendingPermissions.length)
                .map((a) => [a.id, a.title, a.cwd, a.pendingPermissions]),
            );
      // 指紋の列挙(Vault 含む)が固まったら、時間切れで「変わった」扱いにする。
      // 固まった指紋を待ち続けると一覧が永久に返らなくなる(2026-12-14 の30秒打ち切り連発)。
      const stamp = await stampGate.run();
      return `${resolveConfirmBoxDir()}|${stamp}|${permits}`;
    },
    run: async () => {
      const out = await collect(listedAgents);
      // 画像の本体は控えにも載せない(メモリに base64 を抱えない)。画面へ出すのも枚数・種類だけ。
      return {
        ...out,
        items: out.items.map((it) =>
          it.images
            ? Object.assign({}, it, {
                images: it.images.map((im) => Object.assign({}, im, { data: "" })),
              })
            : it,
        ),
      };
    },
    maxAgeMs: COLLECT_MAX_AGE_MS,
    serveStale: false,
  });
  /**
   * サイドバー走査の使い回し(非同期走査 `readSidebarNotesAsync` の結果)。
   * Vault の指紋(`fileStamp` は使わずスレ一覧の指紋と別にしない: 走査先ディレクトリ配下は
   * 大量 stat になるため、ここは時間 + 直前の結果で回す)。
   * - 画面からの操作(move/save/open)の後は `invalidateCollect` で捨て、古い一覧は出さない。
   * - 通常の取得は前回をすぐ返し、裏で1回だけ読み直す(serveStale)。
   * - 初回だけ待つ。
   */
  let sidebarInflight: Promise<SidebarNotesResult> | null = null;
  let sidebarLast: { at: number; value: SidebarNotesResult } | null = null;
  /** 直近の裏読み直しの失敗理由(前回結果を返しつつ、画面に理由を添えるために控える)。 */
  let sidebarLastError: string | null = null;
  let sidebarGeneration = 0;
  const SIDEBAR_TTL_MS = 10_000;
  /** 前回結果の古さの上限。これを超えたら前回を返さず、エラーで知らせる(古い一覧の出し続け防止)。 */
  const SIDEBAR_STALE_MS = 120_000;
  /** 超えたとき裏で読み直しを待つ最大時間(条件1: 前回一覧は1秒以内に返す)。 */
  const SIDEBAR_WAIT_MS = 800;
  async function readSidebarCached(
    ctx: { paseo?: PaseoApi },
  ): Promise<SidebarNotesResult> {
    const gen = sidebarGeneration;
    const last = sidebarLast;
    const run = async (): Promise<SidebarNotesResult> => {
      const knownAgentIds = await knownAgentIdsFor(ctx.paseo);
      const vaultDir = resolveVaultDir();
      return readSidebarNotesAsync({
        knownAgentIds,
        vaultDir,
        concept: resolveConceptPlan(vaultDir),
      });
    };
    const start = (): Promise<SidebarNotesResult> => {
      const p = run().then(
        (v) => {
          // 無効化後に新しい走査が始まっていたら、そちらの控えを消さない(自分のPromiseのときだけ解除)
          if (sidebarInflight === p) sidebarInflight = null;
          // 読み直しの最中に操作(move/save)が入ったら、操作前の結果は捨てる(古い一覧の復活防止)
          if (gen === sidebarGeneration) {
            sidebarLast = { at: Date.now(), value: v };
            sidebarLastError = null;
          }
          return v;
        },
        (e) => {
          if (sidebarInflight === p) sidebarInflight = null; // 失敗でもフラグは必ず解除する(以後ずっと更新されない事態を防ぐ)
          // 無効化前の失敗を新しい結果に付けない(世代が同じときだけ控える)
          if (gen === sidebarGeneration) {
            sidebarLastError = `ノートを読めません: ${(e as Error).message}`.slice(0, 200);
          }
          throw e;
        },
      );
      return p;
    };
    if (last && sidebarGeneration === gen) {
      const age = Date.now() - last.at;
      if (age < SIDEBAR_TTL_MS) return last.value;
      if (sidebarInflight === null) {
        sidebarInflight = start();
        sidebarInflight.catch(() => undefined); // 裏の失敗は未処理例外にせず、次回コールで再試行させる
      }
      if (age > SIDEBAR_STALE_MS) {
        // 古さの上限を超えた前回結果を返し続けない。ただし待ちは1秒未満で打ち切る(条件1)。
        const waited = await Promise.race([
          sidebarInflight.then(
            () => true,
            () => false,
          ),
          new Promise<boolean>((r) => setTimeout(() => r(false), SIDEBAR_WAIT_MS)),
        ]);
        if (waited && sidebarLast && sidebarGeneration === gen) return sidebarLast.value;
        // 待っても返らない/失敗した: 古い一覧に理由を添えて返し、無限には待たない
        const why = sidebarLastError ?? "ノートの読み直しが返りません(古い一覧を返しています)";
        return { ...last.value, error: why };
      }
      return sidebarLastError
        ? { ...last.value, error: sidebarLastError }
        : last.value;
    }
    sidebarInflight ??= start();
    return sidebarInflight;
  }
  function invalidateSidebar(): void {
    sidebarGeneration += 1;
    sidebarLast = null;
    sidebarInflight = null;
    sidebarLastError = null;
  }

  const invalidateCollect = (): void => {
    invalidateSidebar();
    collectStore.invalidate();
    stampGate.reset();
    badgeCounter?.invalidate();
    windowBRunner.invalidate();
    // 承認待ちの振り分けの短時間控えも捨てる(総司令塔が決めた直後に箱へ出し直さない)
    permitRouteCacheValue = null;
  };

  // --- 承認待ちの振り分け(確認箱に出さず総司令塔の受け箱へ)
  const permitRoute = cachedPermitRouter(resolvePermitRouter());
  let permitRouteCacheValue: { key: string; at: number; value: PermitHideResult } | null = null;
  /**
   * 承認待ちのうち「総司令塔が決めるもの」の ID 群。判定できなければ null(=全部箱に残す)。
   * `cachedPermitRouter` は集合が変わらない限り python を起こさないが、判定は
   * **要求IDを要求IDに1回だけ**受け箱へ投函するので(cache 5秒でも)重複しない。
   */
  async function hideToCoordinator(agents: PermitAgentLike[]): Promise<Set<string> | null> {
    if (!permitRoute) return null;
    const byAgent = new Map<string, PermitAgentInput>();
    for (const a of agents) {
      const id = typeof a.id === "string" ? a.id : "";
      if (!id) continue;
      const pending: Record<string, unknown>[] = Array.isArray(a.pendingPermissions)
        ? (a.pendingPermissions as Record<string, unknown>[])
        : [];
      if (pending.length === 0) continue;
      byAgent.set(id, {
        id,
        title: typeof a.title === "string" ? a.title : "",
        cwd: typeof a.cwd === "string" ? a.cwd : "",
        pending,
      });
    }
    if (byAgent.size === 0) return null;
    const key = [...byAgent.values()]
      .map((a) => `${a.id}:${a.pending.map((p) => String(p.id)).join(",")}`)
      .join("|");
    if (
      permitRouteCacheValue &&
      permitRouteCacheValue.key === key &&
      Date.now() - permitRouteCacheValue.at < 2_000
    ) {
      return permitRouteCacheValue.value.hide;
    }
    const got = await permitRoute([...byAgent.values()]);
    if (!got.ok) return null;
    permitRouteCacheValue = { key, at: Date.now(), value: got };
    return got.hide;
  }

  /** 前回うまく組めた一覧。組み立てが時間切れのときは古い方を出し、画面を固めない。 */
  let lastGoodCollect: CollectResult | null = null;
  const COLLECT_TIMEOUT_MS = 10_000;
  /** サイドバーの一覧は画面を待たせない。カードの組み立てがこれを超えたら前回の一覧か「不明」で進む。 */
  const SIDEBAR_COLLECT_TIMEOUT_MS = 1_500;

  /**
   * `collect` を時間切れつきで引く。`known` が偽は「時間切れで前回の一覧も無い」(返す中身は空)。
   * 時間切れの後も組み立ては裏で続く(stampedCache の単一飛行で二重には走らない)。
   */
  async function collectCachedMark(
    ctx: {
      paseo: { agents: { list(): Promise<{ entries: { agent: PermitAgentLike }[] }> } };
    },
    timeoutMs = COLLECT_TIMEOUT_MS,
  ): Promise<{ out: CollectResult; known: boolean; stale: boolean }> {
    try {
      listedAgents = await ctx.paseo.agents.list();
    } catch (error) {
      listedAgents = error as Error;
    }
    const dir = resolveConfirmBoxDir();
    const work = collectStore.get(dir);
    // 時間切れの後に裏で終わった組み立てでも、前回の一覧を新しい方へ進める(古い結果で上書きしない)。
    const keepIfNewer = (v: CollectResult): void => {
      if (!lastGoodCollect || v.generatedAt >= lastGoodCollect.generatedAt) lastGoodCollect = v;
    };
    work.then(keepIfNewer, () => {});
    const out = await withTimeout(work, timeoutMs);
    if (out) {
      keepIfNewer(out);
      return { out, known: true, stale: false };
    }
    // 時間切れ(Vault のストレージが固まる等)。デーモンの30秒打ち切りまで待たせず、
    // 前回の内容か「読めなかった」理由つきの空を返す。
    return afterTimeout(lastGoodCollect, () => ({
      items: [],
      sources: [
        {
          id: "pending",
          label: "Vault判断ノート",
          ok: false,
          detail: "判断ノートを読めませんでした(応答時間が上限を超えました)",
          count: 0,
        },
      ],
      dir,
      generatedAt: Date.now(),
      ufcMarks: {},
      cardMarks: {},
      vaultUnreadable: false,
    }));
  }

  async function collectCached(
    ctx: {
      paseo: { agents: { list(): Promise<{ entries: { agent: PermitAgentLike }[] }> } };
    },
    timeoutMs = COLLECT_TIMEOUT_MS,
  ): Promise<CollectResult> {
    return (await collectCachedMark(ctx, timeoutMs)).out;
  }

  server.handle(confirmBoxListRpc, async (_input, ctx) => {
    // `vaultUnreadable` は内部の印(サイドバーの札用)。画面との契約には載せない。
    const { vaultUnreadable: _vaultUnreadable, ...out } = await collectCached(ctx);
    // 一覧の各行へ渡す「カードが出せる」印。バッジの総数と同じ Python `answerable` の答え(1か所)。
    // 数えられなければ null(印を出さない=一覧は従来どおり)。
    const { answerableIds, chatConclusions } = await computeBadge(
      vaultSourceEnabled(),
      badgeCounter,
    );
    // 画面が読まない欄は返さない(転送量を減らす)。サーバ側の控えには残っているので ack はそのまま使える。
    // 画面が使う欄(subject/summary/background/threadId/onHold 等)は落とさない。
    return {
      ...out,
      cardReadyNoteIds: answerableIds,
      chatConclusions,
      items: out.items.map((it) => {
        const { threadCandidates: _tc, answerLabel: _al, memberIds: _mi, ...rest } = it;
        return rest;
      }),
    };
  });

  server.handle(confirmBoxImageRpc, async (input) => {
    return { image: readItemImage(resolveConfirmBoxDir(), input.id, input.index) };
  });

  // 変更の合図(合図ファイルの mtime。ms)。読めなければ 0=画面は定期取得のまま。
  server.handle(boxSignalRpc, async () => {
    const dir = resolveConfirmBoxDir();
    const mtime = async (name: string): Promise<number> => {
      try {
        return (await fs.promises.stat(path.join(dir, name))).mtimeMs;
      } catch {
        return 0;
      }
    };
    const [box, childThreads] = await Promise.all([
      mtime("box.signal.jsonl"),
      mtime("child_threads.signal.jsonl"),
    ]);
    return { box, child_threads: childThreads };
  });

  server.handle(childThreadsListRpc, async (_input, ctx) => {
    const dir = resolveConfirmBoxDir();
    const { items, dir: readDir } = readConfirmBox(dir);
    const rows = readChildThreads(dir, items, undefined, undefined, true);
    // 司令塔は登録簿に載らない(登録簿は司令塔が建てた子スレだけ)。起こしデーモンの一覧から
    // 生きている司令塔を先頭の行として足す。取れなければ登録簿の並びのまま出す。
    const ids = readCoordinatorIds();
    let threads = adoptOrphans(markCoordinators(rows, ids));
    // 一覧を取れなかったとき、見出しからは開けなくなる(開閉のみ)。黙って挙動を変えず画面へ理由を返す。
    let parentsUnknown = false;
    // 登録簿に載らないスレの取り込みが途中で切れた・取れなかった(一部のスレが出ない)。
    let threadsIncomplete = false;
    try {
      // 開けるかの判定と行の取り込みに使う一覧は**全ページ**辿る。アーカイブ済みは含めない
      // (親の判定は `archivedAt` で落とすので要らない。含めると増え続ける履歴で頁数の上限に当たり、
      // 「後から建てた子司令塔ほど開けない親」という元の症状が戻る。出口レビュー round3 指摘1)。
      let pagedAgents: ListedAgentLike[] | null = null;
      try {
        const paged = await listAllAgents(ctx.paseo.agents, { includeBackground: true });
        pagedAgents = paged.agents;
        // 辿り切れなかった: 後ろのページに居る親は「開けない親」に見えるので、画面に理由を出す。
        // 背景込みを断られた場合(`backgroundDropped`)も背景のスレが親なら同じことが起きるが、
        // 生きている通常のスレは全部見えているので、通知行は出さない(コメントで残す)。
        if (paged.truncated) parentsUnknown = true;
      } catch {
        pagedAgents = null;
        // 1ページ分で代用する。後ろのページに居る親は「開けない親」に見えるので、画面に理由を出す。
        parentsUnknown = true;
      }
      // 印付け(`thread-archived`)に使う一覧。アーカイブ済みを含む1ページだけ見る既存の作りなので、
      // 200件より古いアーカイブ済みスレは印が付かない(既存の残差。出口レビュー round3 指摘1で
      // 「親の判定用とは分ける」判断)。取れなければ空で代用する(印なし=押せるまま)。
      // 既定の一覧を先に1回引く必要はない(取れないときの代わりに使っていたが、空と同じ扱いで足りる。
      // 出口レビュー round1 指摘7a)。
      let forAccess: { entries: { agent: ListedAgentLike }[] } = { entries: [] };
      const fetchArchivedPage = async (): Promise<ListedAgentLike[]> => {
        const page = await ctx.paseo.agents.list({
          filter: { includeArchived: true, includeBackground: true },
        });
        return page.entries.map((e) => e.agent);
      };
      try {
        // 生きている一覧が取れた回は控えを使う(毎回引くと全スレの組み直しが走る)。
        const listed = pagedAgents
          ? await readArchivedPage(
              pagedAgents,
              rows.map((row) => row.agentId),
              fetchArchivedPage,
            )
          : await fetchArchivedPage();
        forAccess = { entries: listed.map((agent) => ({ agent })) };
      } catch {
        // アーカイブ込みを引けない: 印は付かない(閉じたスレは押せるまま)。
      }
      const finalAgents: ListedAgentLike[] = pagedAgents ?? forAccess.entries.map((e) => e.agent);
      // ファイルの `coordinator_id` は古い id を指し続けることがあるので、閉じた司令塔は落とす。
      const alive = dropDeadCoordinators(markCoordinators(rows, ids), finalAgents);
      // 司令塔の行も全ページの一覧から作る(1ページ目だけだと、総司令が2ページ目に落ちたとき
      // 行が出ず、その子が総司令の見出しになって押しても開閉だけになる。既存の欠陥)。
      const coordinators = coordinatorRows(ids, finalAgents, alive);
      // 親の行(司令塔)が出ているなら、その子スレも同じグループへ寄せる。
      threads = adoptOrphans([...coordinators, ...alive]);
      // 登録簿に載っていないスレ(= Paseo の「新しいワークスペース」から人が直接始めたスレ)も行にする
      // (2026-10-24 ユーザー報告)。取れなければ従来どおり登録簿の行だけを出す(行が消えるより出す)。
      // 取り込みは**背景もアーカイブ済みも含めず**引く。背景を含めると、Paseo が内部用途で建てた
      // 背景ワークスペースのスレ(通常の一覧には出ない)まで行として出てしまう。アーカイブ済みを
      // 含めると、増え続ける履歴で頁数の上限に当たり、`truncated` が**平常時にも立つ**
      // (= 縮退通知の狼少年化。出口レビュー round2 指摘1)。`mergeUnregisteredThreads` の
      // `archivedAt` の弾きは保険として残す(ホストの既定が変わっても閉じたスレを行にしない)。
      // ピン止めは保存値を反映する(反映しないと、ピン止めした未登録スレが次の取得で黙って外れる。
      // 出口レビュー round1 指摘3)。
      let unregisteredAgents: ListedAgentLike[] = [];
      try {
        const unregistered = await listAllAgents(ctx.paseo.agents);
        unregisteredAgents = unregistered.agents;
        // 頁数の上限・途中の頁の失敗: 一部のスレが出ない(=元の「出ない」症状と見分けが付かないので通知)。
        if (unregistered.truncated) threadsIncomplete = true;
        if (unregistered.agents.length > 0) {
          threads = mergeUnregisteredThreads(
            threads,
            unregistered.agents,
            ids,
            new Set(readChildThreadPins(dir)),
            // 畳み済みなのに Paseo に残っている1本を「未登録の新しいスレ」として復活させない
            // (2026-10-27 通し検証B 指摘4。畳み直しは登録簿の `retry_listed_archives` が行う)
            readArchivedChildThreadIds(dir),
            // 登録簿に載っているスレは、行に出ていなくても「未登録」ではない(2026-10-27 実測の
            // `12b4eab`。畳み済みの自分+見出しになる常駐の子の組は下の2つの弾きをすり抜けていた)
            readKnownChildThreadIds(dir),
          ).rows;
        }
      } catch {
        // 一覧が引けない: 登録簿の行だけで続ける(通知行で理由を出す)。
        threadsIncomplete = true;
      }
      // 並びは既存行と同じく保存された手動順を最後に適用する(足した未登録スレを後ろに置く)。
      // 足した行のピン止めは `mergeUnregisteredThreads` が状態の帯に出すだけに留め、**並びは動かさない**:
      // 登録簿の行のピン止めはグループ内の先頭へ寄せるが、そのグループの `parentAgentId` は
      // クライアントで欠ける(`buildUpperRows`)。ここで寄せると上の段の先頭へ跳ぶので、規則を揃えない
      // (出口レビュー round1 指摘3。先頭へ寄せたい場合は未登録行にも親 id を渡す設計変更が要る)。
      const savedOrder = readChildThreadOrder(dir);
      threads = applyChildThreadOrder(threads, savedOrder);
      // 押して開けるか。いまの判定は**スレのアーカイブと `closed`**だけを止める
      // (`thread-liveness.ts` のコメント参照)。ワークスペースがアーカイブ済みの場合は
      // ここへ生きている id しか渡していないため `workspace-archived` が付かない
      // (出口レビュー round2 指摘2。既存の欠陥として残差に記録。挙動は変えない)。
      // 引けなければ空の印を付ける(=行は今まで通り押せる)。
      // 入力は1ページ目のアーカイブ込み一覧と**全ページの取り込み一覧**を合わせる(200件より古い
      // 未登録スレも「開ける」と判定する。アーカイブ済みの印は1ページ目の一覧が担う。
      // 出口レビュー round1 指摘4)。
      let access: Map<string, ThreadAccess> = new Map();
      try {
        const live = await listLiveWorkspaceIds(ctx);
        const byId = new Map(
          [...forAccess.entries, ...unregisteredAgents.map((agent) => ({ agent }))].map((e) => [
            String(e.agent.id ?? ""),
            e.agent,
          ]),
        );
        access = threadAccessById(
          [...byId.values()],
          live.ids.map((workspaceId) => ({ workspaceId })),
        );
      } catch {
        access = new Map();
      }
      threads = applyThreadAccess(threads, access);
      // 行の左端の点(橙=承認待ち / 赤=失敗 / 青=実行中 / 緑=新着)。判定は純正 Paseo と同じで、
      // `pendingPermissions` と `attentionReason` が要るため**実時間の一覧からここで決める**
      // (`server/agent-state-dots.ts`)。一覧に居ない行は null(点を出さない=推測しない)。
      // 入力は全ページの一覧と、アーカイブ済みを含む1ページ目の一覧(アーカイブ済みは判定側で落とす)。
      // 点と機械状態は同じ優先(後に引いた一覧が勝つ)で決める。
      // 点と機械状態に同じ一覧を渡す(並べ方のずれを構造で起こさないため、結合は1か所)。
      const dotAgents = [...forAccess.entries.map((e) => e.agent), ...finalAgents];
      threads = applyStateDots(threads, stateDotsById(dotAgents), liveStatusById(dotAgents));
      // 未回答カードは確認箱の画面と同じ集め方で読む(Vault の判断ノートも含む)。
      // 一覧の取得を固まった Vault の読み取りで止めない(時間切れは短く。前回の一覧があれば使う)。
      let got: { out: CollectResult; known: boolean; stale: boolean } | null = null;
      let cardReadError = "";
      try {
        got = await collectCachedMark(ctx, SIDEBAR_COLLECT_TIMEOUT_MS);
      } catch (error) {
        cardReadError = (error as Error).message;
      }
      const card = cardReadOf(
        got && {
          items: got.out.items,
          known: got.known,
          vaultUnreadable: got.out.vaultUnreadable,
          stale: got.stale,
        },
        items,
      );
      if (card.unknown) {
        const vaultDetail = got?.out.sources.find((s) => s.id === "pending" && !s.ok)?.detail ?? "";
        console.warn(
          `[child-threads] 未回答カードを読めず、止まった行の札は決めつけない: ${
            cardReadError || (got && !got.known ? "時間切れ(前回の一覧も無い)" : vaultDetail)
          }`,
        );
      }
      threads = applyOpenCards(threads, card.items, card.unknown);
      // 完了箱C(完了報告の窓口)の行だけ、読んでいない報告があるあいだ「未読あり」にする
      // (2026-10-26 ユーザー依頼。橙は判断待ち専用なので緑=新着を使う)。既読は Paseo の
      // attention が消えた時点で判る(`server/window-unread.ts`)。点を付けた後に重ねる。
      threads = applyWindowUnread(
        threads,
        [...finalAgents, ...forAccess.entries.map((e) => e.agent)],
        readWindowId(),
      );
      // 子を持つ親(=グループ見出し)のうち、一覧に生きていて開けるものを「開ける親」にする。
      // 子司令塔はデーモンの `coordinator_id` に載らないため、これが無いと見出しを押しても開けない
      // (2026-10-24 ユーザー報告)。行は増やさない(親の行は見出しが既に担う)。
      // 親の判定は**全ページ**の一覧で行う(1ページ目だけだと、後から建てた子司令塔ほど
      // 「開けない親」に落ちて見出しが開閉だけになる。出口レビュー round2 指摘1)。
      threads = markOpenableParents(threads, finalAgents, access);
      // 閉じた中核スレは「終了」でなく「待機中」、終わった閉じ行と非表示 id は外す(2026-10-28)。
      threads = dropFinishedClosedRows(
        promoteCoreRows(standbyForCoreClosed(threads, readCoreWindowIds()), readCoreWindowIds()),
        readCoreWindowIds(),
        readSidebarHiddenIds(),
      );
      // 判断窓口Aを一覧の先頭(ピン止めグループの一番上)に置く(2026-11-01 ユーザー指示「一番上にしたい」)。
      // 役(`judgment_window/windows/A.id`)で引くので、乗り換えで id が変わっても保存順に無い
      // 新しい id が末尾へ落ちることがない。保存順に居るとき(=ユーザーがドラッグして決めた位置)は
      // 動かさない: 寄せ続けると、下へ動かした直後に毎回先頭へ戻ってしまう。並びの保存は書き換えない。
      threads = hoistRowsToTop(threads, readSidebarTopAgentIds(), savedOrder);
    } catch {
      threads = adoptOrphans(markCoordinators(rows, ids));
      parentsUnknown = true;
      threadsIncomplete = true;
    }
    // 壁打ち/補助スレの振り分けは最後に付ける(確実な壁打ちと1件スレだけ壁打ち、それ以外は補助)。
    threads = dropStoppedDoneHeadings(threads);
    threads = applyAuxGroup(threads, readChildThreadSides(dir), readOneThreadIds(dir));
    writeSidebarSnapshot(dir, threads);
    return {
      threads,
      dir: readDir,
      generatedAt: Date.now(),
      orderIsManual: readChildThreadOrder(dir).length > 0,
      // ピンのファイルが壊れていても一覧は出すが、黙って「ピン無し」に見せない(画面は console.warn)。
      pinReadError: childThreadPinsReadError(dir),
      parentsUnknown,
      threadsIncomplete,
    };
  });

  /**
   * 行のアーカイブ(agent + そのスレの workspace)。完了→確認箱→アーカイブの自動経路
   * (`child_thread_registry.archive_confirmed`)と同じ2つを閉じる。一覧(登録簿)は書き換えない
   * — サイドバーは Paseo 側のアーカイブと登録簿の同期(`child_thread_registry.sync`)で消える。
   * 実行中のスレは止めないよう断る(会話を途中で殺さない)。ワークスペースは、このスレ以外に
   * 生きている(closed 以外の)スレが1本でも居れば閉じない。数えられないときも閉じない。
   */
  server.handle(childThreadsArchiveRpc, async (input, ctx) => {
    // 司令塔自身は畳まない(2026-10-23 24:22 に paseo_ui の司令塔 6f957aa9 がこの経路でアーカイブされ、
    // その領域の起こし通知が「司令塔が見つからない」で全滅した)。判定材料は起こしデーモンが持つ実行時の
    // 正本(`domains/<領域>/coordinator_id`)で、サイドバーの行と同じ出所。**refresh より前**に断る
    // (refresh はアーカイブ状態を解いてしまうため、断るだけの操作で状態を動かさない)。
    // 本スレッドの作業ブランチは `00e3f5082` から切っており、この行は後から本番ブランチ
    // `topos-customizations` にだけ入った(マージ時に本番の防御を外さないため戻す。2026-10-24)。
    if (readCoordinatorIds().includes(input.agentId)) {
      return {
        ok: false,
        message: "司令塔のスレはアーカイブできません(畳むとその領域の起こし通知が止まります)",
      };
    }
    const ref = ctx.paseo.agents.ref(input.agentId);
    try {
      await ref.refresh();
    } catch (error) {
      return { ok: false, message: `スレの状態を取得できません: ${(error as Error).message}` };
    }
    const agent = ref.current();
    if (!agent)
      return { ok: false, message: "スレが見つかりません(既にアーカイブ済みかもしれません)" };
    if (agent.status === "running" || agent.status === "initializing") {
      return {
        ok: false,
        message: "実行中のスレはアーカイブできません(止まってから操作してください)",
      };
    }
    // ワークスペースを閉じる前に、そのワークスペースを共有している他のスレを数える。
    const workspaceId = typeof agent.workspaceId === "string" ? agent.workspaceId : "";
    // 数えられない・上限に達した・ページ情報が欠けているときは**閉じない**(共有ワークスペースを
    // 巻き込む方の事故の方が重い)。そのため安全側の失敗もここで null ではなく unsafe として返す。
    const UNSAFE = (detail: string): WorkspaceArchiveDecision => ({
      safe: false,
      message: `スレをアーカイブしました。ワークスペースの共有状態を確認できないため閉じませんでした(${detail})`,
    });
    const countMembers = async (): Promise<WorkspaceArchiveDecision> => {
      try {
        const listed = await ctx.paseo.agents.list({
          includeBackground: true,
          page: { limit: WORKSPACE_SCAN_LIMIT },
        });
        // `entry.agent.workspaceId` で数える(`entry.project.projectKey` は
        // projectId であって workspaceId ではないため、同じプロジェクトの別
        // workspace と混ざる)。
        const members = listed.entries
          .filter((entry) => entry.agent.workspaceId === workspaceId)
          .map((entry) => ({
            id: entry.agent.id,
            status: entry.agent.status,
            archived: entry.agent.archivedAt != null,
          }));
        // `hasMore` が無い/undefined の経路を「続き無し」と読み替えない(読めないなら安全側)。
        // 一覧が上限ちょうどのときは、続きが無いと言い切れる場合を除き切れている可能性を残す。
        const hasMore =
          listed.pageInfo?.hasMore !== false &&
          (members.length >= WORKSPACE_SCAN_LIMIT || listed.pageInfo?.hasMore === true);
        return decideWorkspaceArchive(input.agentId, members, hasMore);
      } catch (error) {
        return UNSAFE((error as Error).message);
      }
    };
    const decision = workspaceId ? await countMembers() : null;
    try {
      await ref.archive();
    } catch (error) {
      return { ok: false, message: `スレをアーカイブできません: ${(error as Error).message}` };
    }
    if (!workspaceId) {
      return { ok: true, message: "スレをアーカイブしました(ワークスペースは不明のため未処理)" };
    }
    // 判定直後に同じワークスペースへ新しいスレが生まれる競合があるので、閉じる直前に数え直す
    // (窓は消えないが縮む。closed は数えないので、いま閉じた自分が増えても判定は変わらない)。
    const second = await countMembers();
    const blocker = [decision, second].find((d): d is { safe: false; message: string } => {
      return d != null && !d.safe;
    });
    if (blocker) {
      return { ok: true, message: blocker.message };
    }
    try {
      await ctx.paseo.workspaces.archive(ctx.paseo.workspaces.ref(workspaceId));
      return { ok: true, message: "スレとワークスペースをアーカイブしました" };
    } catch (error) {
      // スレは閉じた。ワークスペースは残ったので、そのことを言う(黙って成功にしない)。
      return {
        ok: true,
        message: `スレはアーカイブしましたが、ワークスペースを閉じられません: ${(error as Error).message}`,
      };
    }
  });

  // ピン止めの切り替え。保存先は `child_threads_pins.json` だけで、登録簿(`child_threads.json`)は触らない。
  server.handle(childThreadsPinRpc, async (input) => {
    try {
      const pins = writeChildThreadPin(resolveConfirmBoxDir(), input.agentId, input.pinned);
      return { ok: true, pins };
    } catch (error) {
      return {
        ok: false,
        pins: [],
        message: `ピン止めを保存できません: ${(error as Error).message}`,
      };
    }
  });

  // 壁打ち⇔補助スレの振り分け。保存先は `child_threads_sides.json` だけ(登録簿は触らない)。
  server.handle(childThreadsSideRpc, async (input) => {
    try {
      writeChildThreadSide(resolveConfirmBoxDir(), input.agentId, input.side);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: `振り分けを保存できません: ${(error as Error).message}` };
    }
  });

  server.handle(childThreadsSetOrderRpc, async (input) => {
    try {
      // 並び順は `child_threads_order.json` にだけ書く(既存の child_threads.json は触らない)。
      const order = writeChildThreadOrder(resolveConfirmBoxDir(), input.order);
      return { ok: true, order };
    } catch (error) {
      return { ok: false, order: [], message: `保存できません: ${(error as Error).message}` };
    }
  });

  // 窓口Bの右側の「指示の一覧」。組み立ても Python 1か所に任せ、ここは呼んで返すだけ(読み取り専用)。
  // スクリプトの有無は呼ぶたびに見る(デーモンを止めずにチェックアウトを移しても読み直せる)。
  // サイドバー下端・使用量の真上の「子スレの起動先」。読み書きは `scripts/child_provider_mode.py` だけを通し、
  // 切り替えたら読んだ内容を捨てる。
  const spawnProviderReader = cachedSpawnProviderReader(resolveSpawnProviderReader());
  const spawnProviderSetter = resolveSpawnProviderSetter(spawnProviderReader);
  server.handle(spawnProviderShowRpc, async () => spawnProviderReader());
  server.handle(spawnProviderSetRpc, async (input) => {
    const result = await spawnProviderSetter(input);
    spawnProviderReader.forget();
    return result;
  });
  const spawnProviderReviewSetter = resolveSpawnProviderReviewSetter(spawnProviderReader);
  server.handle(spawnProviderReviewSetRpc, async (input) => {
    const result = await spawnProviderReviewSetter(input);
    spawnProviderReader.forget();
    return result;
  });
  const spawnProviderBillingSetter = resolveSpawnProviderBillingSetter(spawnProviderReader);
  server.handle(spawnProviderBillingSetRpc, async (input) => {
    const result = await spawnProviderBillingSetter(input);
    spawnProviderReader.forget();
    return result;
  });

  server.handle(windowBInstructionsRpc, async (input) =>
    compactInstructionJobs(await windowBRunner(input.limit)),
  );

  server.handle(windowBAgentRpc, async (_input) => {
    // スレの有無とアーカイブはここでは見ない(ctx.paseo の形はホストで変わりうる)。
    // 候補を Python と同じ順で返し、選ぶのはクライアントが一覧で決める
    // (pickWindowBAgentId: 一覧に居てアーカイブされていない最初の1つ)。
    const r = resolveWindowBAgentCandidates();
    return {
      candidateIds: r.candidateIds,
      reason: r.reason,
      source: r.source,
      message: windowBOpenErrorText(r) || r.message,
    };
  });

  // 2026-11-22 束ねJ-1: 開く前に「引退した壁打ちか」を返す。**Paseo へ状態を引かない**
  // (`fetch_agent_request` 自体がアーカイブを解くため)。記録はファイル直読み。
  server.handle(walltalkRetiredRpc, async (input) => ({
    retired: isRetiredWalltalk(input.agentId),
    fallbackRetired: input.fallbackId === null ? false : isRetiredWalltalk(input.fallbackId),
  }));

  server.handle(confirmBoxCountRpc, async (input, ctx) => {
    // 再起動直後(判断カードの行がまだ無い)でも自動出題を始める。2回目以降は何もしない。
    ensureAutoAsk(ctx.paseo);
    const { items, sources, generatedAt } = await collectCached(ctx);
    // 数える側と並べる側の SSOT は `judgmentBadgeRows`。判断タブの既定の一覧と同じ関数を通すので、
    // バッジの数と一覧のカード数は必ず一致する(2026-11-21 ユーザー「バッジ1つだけど、中見ると4件」)。
    // 以前はここだけ `countJudgmentCounted`(Vault ノート + permit)で数え、画面は `judgmentTabRows` で
    // 並べていたため、ノートになっていない箱の判断行や返事待ちの行だけ数がずれた。
    const open = judgmentBadgeRows(items);
    // N の対象(Vault ノート)を読めなかった/読まない設定のときは 0 件を「判断待ちなし」と誤読させない。
    // 出所が failedSources に入っていれば `collect` が Vault を読めなかった(`applyVaultSource(..., true)`)。
    const openKnown = vaultSourceEnabled() && sources.every((src) => src.ok);
    // バッジは失敗しても0で返す(件数が取れないだけで確認箱そのものは開けるようにする)
    let bugs = 0;
    try {
      // バッジ=**まだ終わっていない**報告(2026-10-26 ユーザー判断。以前は status==="new" だけ数えていた)
      bugs = countOpenReports(readFeedbackReports().reports);
    } catch {
      bugs = 0;
    }
    // サイドバーのバッジ=**窓口Aがいま出せる件数**(判定は判断窓口の Python 1か所)。承認待ち(permit)は
    // 足さない: 窓口は permit を出さないので、足すと窓口の答えを書き換えて既存の行と二重に数える。
    // 2026-10-28 ユーザー「そしたらバッジださないでよ。そして開くとカードあったけど？」: 判断ノートの
    // open を全部数えていたため、裏方が検討中の件まで数えて窓口と食い違った。
    // 上の `open` では 0 を確定しない(`computePresentable` の説明。出口レビュー2巡目 指摘1)。
    // 「/ 総数」の総数も Python(badge-count の total)の答え。上の `open`(TS 側の数え方)とは別に持つ。
    const {
      presentable,
      total: presentableTotal,
      consulting: presentableConsulting,
      answerableIds: presentableAnswerableIds,
    } = await computeBadge(vaultSourceEnabled(), badgeCounter);
    // 送信済みで返事待ちのカードは数から外す(返事が来れば台帳から自然に戻る)。
    let awaitingReply = 0;
    let awaitingInTotal = 0;
    try {
      const rows = boxRows(resolveConfirmBoxDir());
      const nowMs = Date.now();
      awaitingReply = countAwaitingReply(open, rows, nowMs);
      // total(answerable_ids)に入る件だけを total から引く。入らない件を引くとバッジが過小・負になる。
      awaitingInTotal = countAwaitingReply(
        open,
        rows,
        nowMs,
        presentableAnswerableIds === null ? null : new Set(presentableAnswerableIds),
      );
    } catch {
      awaitingReply = 0;
      awaitingInTotal = 0;
    }
    const shownTotal =
      presentableTotal === null ? null : Math.max(0, presentableTotal - awaitingInTotal);
    const shownPresentable =
      presentable === null || shownTotal === null ? presentable : Math.min(presentable, shownTotal);
    return {
      // バッジ = 判断タブの既定の一覧に出るカードの数。返事待ちも一覧に出ているので引かない
      // (引くと「バッジ1・一覧4」になる。2026-11-21)。
      open: open.length,
      openKnown,
      presentable: shownPresentable,
      presentableTotal: shownTotal,
      presentableConsulting,
      awaitingReply,
      blocking: open.filter((i) => i.priority === "blocking").length,
      permits: open.filter((i) => i.kind === "permit").length,
      failedSources: sources.filter((src) => !src.ok).length,
      notifications: countUrgentUnreadNotifications(items),
      bugs,
      reports: safeUnreadReports(),
      generatedAt,
    };
  });

  // 押された項目を**箱に実在するものと突き合わせて**から書く(クライアントの言い分で任意の id を閉じない)。
  // 種類と操作も閉じた列挙で縛る: 通知は既読のみ、子スレの完了まとめは承認のみ、それ以外はこの画面から閉じない
  // (判断待ちの項目をここから既読にすると、誰も選んでいないのに「決まった」扱いになってしまう)。
  function ackReject(item: ConfirmBoxItem | undefined, action: "read" | "approve"): string | null {
    if (!item) return "この項目は確認箱に見つかりません(消えた可能性があります)";
    if (item.source === CHILD_THREAD_REPORT_SOURCE) {
      return action === "approve" ? null : "完了報告は「確認」でのみ閉じられます";
    }
    if (isNotificationItem(item))
      return action === "read" ? null : "通知は既読でしか閉じられません";
    return "判断が必要な項目は一覧から選んで答えてください(この画面では閉じられません)";
  }

  server.handle(confirmBoxAckRpc, async (input, ctx) => {
    try {
      const dir = resolveConfirmBoxDir();
      const items = (await collectCached(ctx)).items;
      const target = items.find((i) => i.id === input.id);
      const reject = ackReject(target, input.action);
      if (reject) return { ok: false, message: reject };
      for (const id of target?.memberIds ?? [input.id]) appendAck(dir, id, input.action);
      invalidateCollect();
      return {
        ok: true,
        message: input.action === "approve" ? "確認しました" : "既読にしました",
      };
    } catch (error) {
      return { ok: false, message: `記録できません: ${(error as Error).message}` };
    }
  });

  // 「通知」タブの「すべて既読」。`ackall` は判断待ち(選択肢あり)まで既読にしてしまうので使わず、
  // いま通知タブに出ている未読だけを1件ずつ ack する(見えていないものを既読にしない)。
  server.handle(confirmBoxAckAllRpc, async () => {
    try {
      const dir = resolveConfirmBoxDir();
      const { items } = readConfirmBox(dir);
      const unread = items.filter((i) => isNotificationItem(i) && i.state === "new");
      for (const item of unread) appendAck(dir, item.id, "read");
      invalidateCollect();
      return { ok: true, message: `通知 ${unread.length}件を既読にしました` };
    } catch (error) {
      return { ok: false, message: `記録できません: ${(error as Error).message}` };
    }
  });

  server.handle(feedbackReportsListRpc, async () => {
    const ctx = loadProgressContext(readConfirmBox(resolveConfirmBoxDir()).items);
    const { reports, sources } = readFeedbackReports(undefined, undefined, ctx);
    return { reports, sources, generatedAt: Date.now() };
  });

  server.handle(feedbackScreenshotRpc, async (input) =>
    readFeedbackScreenshot(input.name, resolveFeedbackDirs()),
  );

  server.handle(confirmBoxDecideRpc, async (input) => {
    if (!input.key) return { ok: false, message: "key が空です" };
    const reject = input.chosen === REJECT_CHOICE;
    if (reject && !input.reason.trim()) {
      return { ok: false, message: "却下にはコメントが必要です(理由を書いてください)" };
    }
    const commentedDone = isCommentedDone(input);
    const noteReason = commentedDone ? DONE_COMMENTED_REASON : input.reason;
    try {
      // Vault の判断ノートへの回答は、まずノート(正本)を answered にする。失敗したら台帳にも書かない。
      let noteNote = "";
      if (input.key.startsWith(VAULT_KEY_PREFIX)) {
        const noteItem = (await readVaultDecisionsAsync()).items.find((i) => i.key === input.key);
        const option = noteItem?.options.find((o) => o.id === input.chosen);
        if (input.chosen !== null && !reject && !option) {
          return { ok: false, message: `選択肢 ${input.chosen} はこの判断にありません` };
        }
        const label = option?.label ?? null;
        const file = answerVaultDecision({
          key: input.key,
          chosenId: input.chosen,
          chosenLabel: label,
          reason: noteReason,
          reject,
        });
        noteNote = `・ノート更新 ${file.split("/").pop()}`;
      } else {
        // 箱側の行(画像つき・UFC)で答えたときは、claim しているノートも閉じる(open のまま残さない)
        noteNote = answerClaimingNoteForBoxRow(input.key, input.chosen, noteReason, reject);
      }
      invalidateCollect();
      try {
        appendDecision(resolveConfirmBoxDir(), {
          key: input.key,
          chosen: input.chosen,
          // 却下は「推奨と別の選択肢を選んだ」ではなく問いの取り下げ。推奨の的中集計(matched)を汚さない
          recommended: reject ? null : input.recommended,
          depth: input.depth,
          reason: input.reason,
          source: input.source,
          ...closeKindField(reject, commentedDone),
        });
        // 台帳を書く間に作られた控えも捨てる
        invalidateCollect();
      } catch (ledgerError) {
        // ノート(正本)は更新済み。台帳だけ失敗しても再回答は「上書きしません」で詰むので、成功として警告を添える。
        if (!noteNote) throw ledgerError;
        return {
          ok: true,
          message: `ノートは更新しました(${input.key})が台帳への記録に失敗: ${(ledgerError as Error).message}${noteNote}`,
        };
      }
      return {
        ok: true,
        message: decideMessage(input, reject, commentedDone, noteNote),
      };
    } catch (error) {
      return { ok: false, message: `記録できません: ${(error as Error).message}` };
    }
  });

  // 決定を取り消して未決定へ戻す。決定の行・回答原文は消さず、取り消しを追記する。投函元へは受け箱で知らせる。
  server.handle(confirmBoxUndoRpc, async (input) => {
    if (!input.key) return { ok: false, message: "key が空です" };
    try {
      const dir = resolveConfirmBoxDir();
      let dest: string | null = null;
      let prev = "";
      let subject = input.key;
      if (input.key.startsWith(VAULT_KEY_PREFIX)) {
        const was = (await readVaultDecisionsAsync()).decided.find((i) => i.key === input.key);
        if (was) subject = was.subject;
        const r = reopenVaultDecision(input.key);
        prev = r.prev;
        dest = r.threadId ?? r.threads[0] ?? null;
      } else {
        const row = readConfirmBox(dir).items.find((i) => i.key === input.key);
        if (!row || row.state !== "approved") {
          return { ok: false, message: "この判断は決定済みではありません(すでに戻っています)" };
        }
        subject = row.subject;
        dest = row.threadId ?? (row.threadRef?.kind === "paseo_agent" ? row.threadRef.id : null);
      }
      // 台帳へ先に追記する(通知だけ届いて台帳が決定のまま、を避ける)。通知の結果は notified に載せられないので false で書く
      appendUndo(dir, {
        key: input.key,
        prevChosen: prev || null,
        notified: false,
        source: "confirm_box_ui",
      });
      let notified = false;
      if (dest) {
        notified = await enqueueFromPane({
          dest,
          text:
            `[確認箱] 決定が取り消されました(ユーザーが押し間違いを戻しました): 「${subject}」(${input.key})。` +
            "この判断は未決定に戻り、ユーザーが選び直します。すでにこの決定を受けて進めた作業があっても、" +
            "巻き戻しはしていません(新しい決定が出るまで、その作業は保留にしてください)。" +
            (prev ? ` 取り消した決定: ${prev}` : ""),
        });
      }
      invalidateCollect();
      return {
        ok: true,
        message: `戻しました(${input.key})` + notifyNote(dest, notified),
      };
    } catch (error) {
      return { ok: false, message: `戻せません: ${(error as Error).message}` };
    }
  });

  server.handle(confirmBoxPermitRpc, async (input, ctx) => {
    try {
      // 応答の前に**実物の承認待ちを引き直す**。理由は2つ:
      // (1) 押された actionId の `behavior` は実物にしか書かれていない(クライアントに名乗らせない)
      // (2) 既に解消済み(別画面で答えた/タイムアウト)なら、黙って成功にしない
      const result = await ctx.paseo.agents.list();
      const agent = result.entries.find((entry) => entry.agent.id === input.agentId)?.agent;
      if (!agent) {
        return { ok: false, message: "エージェントが見つかりません(アーカイブ済みかもしれません)" };
      }
      const perm = (agent.pendingPermissions ?? []).find((p) => p.id === input.requestId);
      if (!perm) {
        return { ok: false, message: "この承認待ちは既に解消されています" };
      }
      // 質問への回答。**実物の質問**と突き合わせて `updatedInput.answers` を組み立てる
      // (クライアントの言い分をそのまま上流へ流さない)。
      if (input.answers) {
        const built = questionResponse(perm, input.answers);
        if (!built.ok) return { ok: false, message: built.message };
        await ctx.paseo.agents
          .ref(input.agentId)
          .respondToPermission({ requestId: input.requestId, response: built.response });
        invalidateCollect();
        return { ok: true, message: "回答を送りました" };
      }

      const response = permitResponse(perm, input.actionId);
      if (answerlessAllowBlocked(perm, response)) {
        // 画面にフォームが出ていない場合(質問が読めなかった等)は、その旨を言う。
        return {
          ok: false,
          message: permitQuestions(perm)
            ? "この承認待ちは質問です。選択肢を選んで回答するか、拒否してください"
            : "この質問は読み取れませんでした。スレで答えるか、拒否してください",
        };
      }
      await ctx.paseo.agents
        .ref(input.agentId)
        .respondToPermission({ requestId: input.requestId, response });
      invalidateCollect();
      return { ok: true, message: `応答しました(${response.behavior})` };
    } catch (error) {
      // 上流の失敗は理由が読み取りにくい(例: opencode v2 の複数選択は配列を要求する)。
      // 黙って失敗したように見せず、次に取れる手を示す。
      return {
        ok: false,
        message: `応答できませんでした(${(error as Error).message})。項目が残る場合はスレで答えてください`,
      };
    }
  });

  server.handle(priorityListRpc, async (_input, ctx) => {
    const dir = resolveConfirmBoxDir();
    const { projects: all, updatedTs } = readLedger(dir);
    const { visible, archived, standing } = splitArchived(all);
    // 動いている子スレの件数は一覧を作るたびに数える(保存しない=古い数を出さない)
    const threads = await readLiveThreads(ctx, dir);
    const withRunning = (rows: PriorityProject[]): PriorityProject[] =>
      rows.map((p) => ({
        ...p,
        running: countRunning(p, threads, readMembershipRow(dir, p.id)),
      }));
    return {
      projects: withRunning(visible),
      archived: withRunning(archived),
      standing: withRunning(standing),
      replies: readReplies(dir),
      updatedTs,
    };
  });

  server.handle(priorityArchiveRpc, async (input) => {
    try {
      return archiveProject(resolveConfirmBoxDir(), input.id, input.archived);
    } catch (error) {
      return { ok: false, message: `アーカイブできません: ${(error as Error).message}` };
    }
  });

  server.handle(priorityStandingRpc, async (input) => {
    try {
      return markStanding(resolveConfirmBoxDir(), input.id, input.standing);
    } catch (error) {
      return { ok: false, message: `移せません: ${(error as Error).message}` };
    }
  });

  server.handle(priorityDetailRpc, async (input, ctx) => {
    const dir = resolveConfirmBoxDir();
    const project = findProject(dir, input.id);
    if (!project) return null;
    // 登録簿が読めなくても中身(説明・未決の判断)は出す。子スレ欄だけ空になる
    const threads = await readLiveThreads(ctx, dir);
    const detail = buildPriorityDetail(
      project,
      threads,
      readOpenQuestions(dir, project.name),
      readMembershipRow(dir, project.id),
    );
    // 束の経過は取れなくても詳細は開ける(失敗・時間切れは欄を出さないだけ)
    const bundle = await readBundleField(resolveBundleRunner(), project.id);
    return bundle ? { ...detail, bundle } : detail;
  });

  server.handle(priorityMoveRpc, async (input) => {
    try {
      return moveProject(resolveConfirmBoxDir(), input.id, input.toRank);
    } catch (error) {
      return { ok: false, message: `並べ替えできません: ${(error as Error).message}` };
    }
  });

  server.handle(prioritySayRpc, async (input) => {
    try {
      return sayToLedger(resolveConfirmBoxDir(), input.text);
    } catch (error) {
      return { ok: false, message: sendErrorNotice(error) };
    }
  });

  // 画像ごとのコメントの保存(端末をまたいで同じものが見える。送信は「完了」でクライアントがまとめて行う)。
  server.handle(imageCommentsGetRpc, async (input) => {
    try {
      return {
        ok: true,
        comments: listImageComments(resolveConfirmBoxDir(), input.itemId, input.sig),
      };
    } catch (error) {
      return {
        ok: false,
        message: `コメントを読めません: ${(error as Error).message}`,
        comments: [],
      };
    }
  });
  server.handle(imageCommentsSetRpc, async (input) => {
    try {
      const dir = resolveConfirmBoxDir();
      return {
        ok: true,
        comments: setImageComment(dir, input.itemId, input.index, input.text, {
          count: input.count,
          sig: input.sig,
        }),
      };
    } catch (error) {
      return { ok: false, message: `保存できません: ${(error as Error).message}`, comments: [] };
    }
  });
  server.handle(imageCommentsClearRpc, async (input) => {
    try {
      const dir = resolveConfirmBoxDir();
      return {
        ok: true,
        comments: clearSentImageComments(dir, input.itemId, input.sent, input.sig),
      };
    } catch (error) {
      return { ok: false, message: `保存を消せません: ${(error as Error).message}`, comments: [] };
    }
  });
  server.handle(imageCommentsDropRpc, async (input) => {
    try {
      dropImageComments(resolveConfirmBoxDir(), input.itemId, input.sig);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: `保存を消せません: ${(error as Error).message}` };
    }
  });

  // 読んだ位置(端末をまたいで同じ位置で開き直す)。取得失敗は「記録しない」側に倒し、画面は止めない。
  server.handle(readPositionGetRpc, async (input) => {
    try {
      return getPosition(resolveConfirmBoxDir(), input.agentId, input.title);
    } catch {
      return { enabled: false, seq: null, epoch: null, updatedAt: null };
    }
  });
  server.handle(readPositionSetRpc, async (input) => {
    try {
      return setPosition(
        resolveConfirmBoxDir(),
        input.agentId,
        input.title,
        input.seq,
        input.epoch,
      );
    } catch (error) {
      return {
        ok: false,
        seq: null,
        message: `読んだ位置を保存できません: ${(error as Error).message}`,
      };
    }
  });
  server.handle(readPositionEnableRpc, async (input) => {
    try {
      setReadPositionEnabled(resolveConfirmBoxDir(), input.agentId, input.enabled);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: `切り替えを保存できません: ${(error as Error).message}` };
    }
  });

  // 共有プロジェクト(参加中のものだけ。Topos の範囲つきトークンで取る。鍵・設定が無ければ unconfigured)。
  server.handle(sharedProjectsListRpc, async () => {
    const r = await listProjects();
    return r.ok
      ? { status: "ok" as const, projects: r.projects }
      : { status: r.status, message: r.message, projects: [] };
  });
  server.handle(sharedProjectThreadRpc, async (input) => {
    const r = await fetchThread(input.id);
    return r.ok
      ? {
          status: "ok" as const,
          messages: r.messages,
          latestSeq: r.latestSeq,
          shownMaxSeq: r.shownMaxSeq,
          unread: r.unread,
        }
      : {
          status: r.status,
          message: r.message,
          messages: [],
          latestSeq: 0,
          shownMaxSeq: 0,
          unread: 0,
        };
  });
  server.handle(sharedProjectPostRpc, async (input) => postMessage(input.id, input.text));
  server.handle(sharedProjectReadRpc, async (input) => markRead(input.id, input.seq));
  // フル機能: 許可リスト(API_OPS)の操作だけを Topos へ中継する(任意パスは拒否)。
  server.handle(sharedProjectApiRpc, async (input) => callApi(input));
  // AI生成はPaseo側(Toposは projects_full 鍵ではLLMを呼ばない)。start=prepareまで行いジョブIDを即返す /
  // poll=結果を待つ。生成はこのプロセス内で背景実行(RPCの30秒上限より長いため)。
  let paseoForAi: PluginHandlerContext["paseo"] | null = null;
  const aiJobs = createAiJobs({
    call: (input) => callApi(input, {}, { internal: true }),
    generate: createPaseoGenerator(() => {
      if (!paseoForAi) throw new Error("paseo_unavailable");
      return paseoForAi;
    }),
    // ticket・本文・プロンプト・鍵は渡さない(ジョブ短縮ID・種類・段階・理由コードだけ)
    log: (line) => console.warn(`[topos-confirm-box] ${line}`),
  });
  server.handle(sharedProjectAiStartRpc, async (input, ctx) => {
    paseoForAi = ctx.paseo;
    return aiJobs.start(input);
  });
  server.handle(sharedProjectAiPollRpc, async (input) => aiJobs.poll(input.jobId));

  server.handle(coordinatorTargetRpc, async () => {
    // 総司令塔が退役してアーカイブ済みのスレを指していることがある(2026-10-26 ユーザー決定)。
    // その場合の後継(裏方1)も候補に返し、生死は端末がデーモンへ聞いて選ぶ
    // (`pickCoordinatorTarget`)。ここで一覧を引くと重いので、生死の判定は端末側に置く。
    const fallbackIds = readFallbackCoordinatorIds();
    return {
      agentId: fallbackIds[0] ?? null,
      hubIds: readCoordinatorIds(),
      fallbackIds: fallbackIds.slice(1),
      retiredIds: readRetiredCoordinatorIds(),
    };
  });

  server.handle(cardChatListRpc, async (input) => {
    try {
      const dir = resolveConfirmBoxDir();
      const target = { id: input.id, key: input.key };
      const rows = boxRows(dir);
      // 取り下げたカードは `found:false` で返し、代わりに作られたカードの id を添える
      // (画面はそこへ開き直すか、無ければ閉じる。2026-11-22)。
      const replacement = hiddenReplacement(dir, target, rows);
      return {
        found: cardExists(dir, target, rows),
        messages: readCardChat(dir, target, { topic: input.topic }, rows),
        ...(replacement !== undefined ? { hidden: true } : {}),
        ...(replacement ? { replacedBy: replacement } : {}),
        ...(input.topic ? { pending: panePending(dir, target, Date.now(), rows) } : {}),
      };
    } catch {
      return { found: false, messages: [] };
    }
  });

  /** 生存リストに印を付ける(`live: false` = デーモンの一覧を読み切れていない)。 */
  function markLive(ids: Set<string> | undefined, live: boolean): LiveThreadIndex | undefined {
    return ids ? Object.assign(ids, { live }) : ids;
  }

  /**
   * タップ先にしてよい実在のスレID。2つの出所を**和**にする:
   * (1) 子スレ一覧 `child_threads.json`(サイドバーの既存行)
   * (2) デーモンの**アーカイブされていない**全スレ(`ctx.paseo.agents.list()`。ページ上限200の先も辿る)
   * (2) が要るのは、構想ノートを押して作った深掘りスレが (1) にはまだ載らないため
   * (載らないまま絞ると、毎回「未作成」に見えて2本目を作ってしまう。出口レビュー round2 指摘4)。
   * デーモンが引けないときは (1) だけで続ける。両方引けなければ undefined(=UUID をそのまま使う)。
   */
  async function knownAgentIdsFor(paseo?: PaseoApi): Promise<LiveThreadIndex | undefined> {
    let known: Set<string> | undefined;
    try {
      known = new Set(readChildThreads(resolveConfirmBoxDir()).map((t) => t.agentId));
    } catch {
      known = undefined;
    }
    if (!paseo) return markLive(known, false);
    try {
      const ids = known ?? new Set<string>();
      // 既定ページは200件。セッションが増えると今作ったスレが2ページ目に落ち、存在しないと
      // 誤判定される(→重複作成)ので全ページ辿る。読み切れなければ例外にして (1) へ縮退する。
      let cursor: string | undefined;
      for (let page = 0; page < LIVE_THREAD_PAGES_MAX; page += 1) {
        const live = await paseo.agents.list({
          page: { limit: 200, ...(cursor ? { cursor } : {}) },
        });
        for (const entry of live.entries) if (!entry.agent.archivedAt) ids.add(entry.agent.id);
        cursor = live.pageInfo?.nextCursor ?? undefined;
        if (!cursor) return markLive(ids, true);
      }
      throw new Error("一覧が長すぎます");
    } catch {
      // デーモンの一覧が引けなかった。呼び出し側が「生存リストは不完全」と扱えるよう印を付ける。
      return markLive(known, false);
    }
  }

  server.handle(notesSidebarRpc, async (_input, ctx) => {
    const generatedAt = Date.now();
    try {
      const r = await readSidebarCached(ctx);
      // 時刻は「応答時」ではなく「作った時」。前回結果を返しているとき古く見えるようにする。
      return { ...r, generatedAt: sidebarLast?.at ?? generatedAt };
    } catch (error) {
      // 走査先の設定誤り(バックアップ指定など)は握りつぶさず、空の一覧と理由を返す。
      return {
        notes: [],
        roots: [],
        generatedAt,
        truncated: false,
        scanned: 0,
        error: `ノートを読めません: ${(error as Error).message}`.slice(0, 200),
      };
    }
  });

  // ------------------------------------------------- 構想の「あとで」(2026-10-24 ユーザー指示)

  server.handle(moveConceptNoteRpc, async (input): Promise<MoveConceptNoteOutput> => {
    try {
      const r = await moveConceptNote(path.resolve(input.path), input.to, {
        vaultDir: resolveVaultDir(),
      });
      invalidateSidebar();
      const label = input.to === "later" ? "あとで" : "検討中";
      return {
        ok: true,
        path: r.notePath,
        message: r.result === "already" ? `既に${label}にあります` : `${label}に移しました`,
      };
    } catch (error) {
      return { ok: false, path: null, message: `移せません: ${(error as Error).message}` };
    }
  });

  // ------------------------------------------------- 構想ノート → 深掘りスレ(2026-10-23 決定)

  /**
   * 記録に失敗した(`record: "pending"`)スレID。ノートのパス → ID。
   * 記録できないまま次に押されるとノートには何も残っていないので**2本目**を作ってしまう。
   * この表があれば、次の押下では作成せず**記録だけ再試行**する(出口レビュー round1 指摘1)。
   * プロセス内の表なのでデーモン再起動で失われる(その場合の重複は残る)。
   */
  const unrecordedThreads = new Map<string, string>();
  /**
   * このプラグインが**作った**スレID(ノートのパス → ID と時刻)。記録できている場合も残す。
   * 記録直後は `agents.list` にまだ載っていないことがあり、その間に押すと
   * 「thread: の行を消すと新しく作ります」と案内して2本目を誘発する(round3 指摘4)。
   */
  const createdHere = new Map<string, { threadId: string; at: number }>();
  /** `createdHere` を生きているとみなす時間(一覧への反映待ちとして十分な長さ)。 */
  const CREATED_HERE_TTL_MS = 10 * 60_000;

  function rememberCreated(key: string, threadId: string): void {
    createdHere.delete(key);
    createdHere.set(key, { threadId, at: Date.now() });
    while (createdHere.size > UNRECORDED_MAX) {
      const oldest = createdHere.keys().next().value;
      if (oldest === undefined) break;
      createdHere.delete(oldest);
    }
  }
  const UNRECORDED_MAX = 200;

  function rememberUnrecorded(key: string, threadId: string): void {
    unrecordedThreads.delete(key);
    unrecordedThreads.set(key, threadId);
    while (unrecordedThreads.size > UNRECORDED_MAX) {
      const oldest = unrecordedThreads.keys().next().value;
      if (oldest === undefined) break;
      unrecordedThreads.delete(oldest);
    }
  }

  /** ノートへ記録し、RPC の形に揃える(記録に失敗してもスレは開けるので `ok: true`)。 */
  async function recordThread(
    resolved: string,
    threadId: string,
    vaultDir: string,
    created: boolean,
  ): Promise<OpenConceptThreadOutput> {
    try {
      const { result } = await recordConceptThread(resolved, threadId, { vaultDir });
      // 別の書き手が先に別IDを書いていた(`conflict`)。作ってしまった方(孤児)は開かず、
      // **ノートが指す方**を開く。押下の入口(再試行)と作成直後の両方に効かせるため、
      // 判定はここ1か所に置く(出口レビュー round3 指摘2)。
      const bound = result === "conflict" ? conflictRedirect(readHeadOf(resolved), threadId) : null;
      if (bound) {
        return {
          ok: true,
          threadId: bound,
          created: false,
          record: "already",
          recordError: null,
          message: "",
        };
      }
      return { ok: true, threadId, created, record: result, recordError: null, message: "" };
    } catch (error) {
      return {
        ok: true,
        threadId,
        created,
        record: "pending",
        recordError: (error as Error).message,
        message: "",
      };
    }
  }

  /** 記録後の読み直し用(読めなければ空 = ノートのIDを優先しない)。 */
  function readHeadOf(file: string): string {
    try {
      return readHead(file);
    } catch {
      return "";
    }
  }

  /**
   * 作成中のスレ(ノートのパス → Promise)。60秒で諦めた後も**作成自体は続いている**ので、
   * 次の押下では作り直さずにこれを待つ(round2 指摘2: 諦めた直後に押されると2本目ができ、
   * さらに孤児の方を開いてしまう)。完了したら表から消す。
   */
  const pendingCreates = new Map<string, Promise<string>>();
  /** 作成を始めた時刻(±の待ちに上限を置き、決着しない作成でノートを詰まらせない。round3 指摘3)。 */
  const createStarted = new Map<string, number>();
  /** 諦めた時刻(これ以降に完了したスレは、ノートへ記録できていない)。 */
  const createTimeouts = new Map<string, number>();
  /** 作成が決着しないまま待つのをやめる上限。過ぎたら「作り直すか」をユーザーに任せる。 */
  const CREATE_PENDING_MAX_MS = 10 * 60_000;
  /** 作ったスレのハンドル(ノートのパス → handle)。最初の発話の成否を短く見るためだけに持つ。 */
  const createdHandles = new Map<string, PaseoAgentHandle>();
  /** 最初の発話が通ったかを見る待ち時間。長く待つとタップの反応が鈍るので短く切る。 */
  const START_PROBE_MS = 2_000;

  /**
   * スレを1本作る。**60秒で諦める**(デーモンが応答しないまま押下が固まり、単一飛行の表に
   * 残り続けるのを防ぐ)。諦めた後も作成は続くので、その Promise は `pendingCreates` に残し、
   * 次の押下では**作り直さずに待つ**。
   */
  async function createConceptThread(
    ctx: PluginHandlerContext,
    key: string,
    resolved: string,
    note: ReturnType<typeof frontmatterToNote>,
  ): Promise<string> {
    const existing = pendingCreates.get(key);
    if (existing) {
      // 作成中(前回60秒で諦めた分かもしれない)。待って、まだ駄目なら「作成中」と返す。
      const id = await Promise.race([existing, sleepResolve(PENDING_RETRY_WAIT_MS, "")]);
      if (id) return id;
      const startedAt = createStarted.get(key) ?? Date.now();
      if (Date.now() - startedAt > CREATE_PENDING_MAX_MS) {
        // 決着しない作成はここで諦めて表から外す。**この押下では作らない**が、押し直せば
        // 作り直せる(2本目になりうるので、黙って作らず一度は理由を出す。round3 指摘3)。
        if (pendingCreates.get(key) === existing) pendingCreates.delete(key);
        createStarted.delete(key);
        const minutes = Math.round((Date.now() - startedAt) / 60_000);
        throw new Error(
          `前回の作成がまだ終わっていません(開始から約${minutes}分)。` +
            "もう一度押すと作り直します(2本目になる可能性があります)",
        );
      }
      throw new Error("いま作っています(完了すると次から開けます)");
    }
    // モデルは**デーモンが申告する一覧から選ぶ**。固定IDを書くと、そのIDが受付外の
    // プロバイダに当たったとき「スレはできるが最初の発話が HTTP 400 で失敗」=押しても
    // 開かないように見える失敗になる(2026-10-23 実機)。選べないなら**作らない**。
    const model = await chooseConceptModel((p) => conceptModelCatalog(ctx, p));
    // 作った直後の最初の発話が失敗していないかを見るため、ハンドルを控えておく
    // (成功・失敗は `createAndRecord` が確認して表から消す)。
    createdHandles.delete(key);
    const creating = ctx.paseo.agents.create({
      // 既定はTopos既定(DeepSeek V4.1 flash low)。画面の「最後に選んだモデル」は
      // 端末側にあり插件から読めないため、読めるようになるまでは明示する。
      // モードも明示する: `default`(Always Ask)だと最初のターンで Vault ノート(cwd 外)を
      // 読む所で承認待ちに止まり、ユーザーには「開かない」に見える。
      config: {
        provider: model.providerModel,
        ...(model.thinkingOptionId ? { thinkingOptionId: model.thinkingOptionId } : {}),
        modeId: "bypassPermissions",
      },
      cwd: conceptThreadCwd(),
      title: conceptThreadTitle(note?.title || path.basename(resolved, ".md")),
      prompt: conceptThreadPrompt(note?.conclusion ?? "", resolved),
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`応答がありません(${CREATE_TIMEOUT_MS / 1000}秒)`)),
        CREATE_TIMEOUT_MS,
      );
    });
    const id = creating.then((handle) => {
      createdHandles.set(key, handle);
      return handle.id;
    });
    pendingCreates.set(key, id);
    createStarted.set(key, Date.now());
    void id
      .then((threadId) => {
        // 諦めた後に完成した: ノートへは書けていないので、次に押したら記録だけさせる。
        if (createTimeouts.has(key)) rememberUnrecorded(key, threadId);
        return undefined;
      })
      // 失敗・タイムアウトは呼び出し側が扱う(ここでは片付けだけ)。
      .catch(() => undefined)
      .finally(() => {
        if (pendingCreates.get(key) === id) pendingCreates.delete(key);
        createStarted.delete(key);
        createTimeouts.delete(key);
      });
    try {
      const threadId = await Promise.race([id, timeout]);
      return threadId;
    } catch (error) {
      // 諦めても `pendingCreates` には残す。次の押下は作り直さずに待つ。
      createTimeouts.set(key, Date.now());
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** `ms` 後に `value` を返す(待ち合わせ用)。 */
  function sleepResolve(ms: number, value: string): Promise<string> {
    return new Promise((resolve) => setTimeout(() => resolve(value), ms));
  }

  /** モデル一覧を引く上限。プロバイダのコールドスタートでも一覧自体は少し待てば返る。 */
  const MODEL_CATALOG_TIMEOUT_MS = 20_000;

  /**
   * デーモンが申告するモデル一覧(選定に要る分だけ)。引けなければ null
   * (=このプロバイダは使わない。固定値で補填しない: 受付外のIDで作ると
   * スレだけ増えて最初の発話が失敗する)。
   */
  async function conceptModelCatalog(
    ctx: PluginHandlerContext,
    provider: string,
  ): Promise<ConceptModelOption[] | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), MODEL_CATALOG_TIMEOUT_MS);
    });
    try {
      const result = await Promise.race([
        ctx.paseo.providers.listModels(provider, { cwd: conceptThreadCwd() }).catch(() => null),
        timeout,
      ]);
      if (!result || result.error || !result.models) return null;
      return result.models.map((m) => ({
        provider,
        id: m.id,
        label: m.label,
        isSelectable: m.isSelectable,
        thinkingOptions: m.thinkingOptions?.map((o) => ({ id: o.id })),
      }));
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** 対象ノート(解決済みパス・Vault の根・RPC が受け取ったパス)。 */
  interface NoteContext {
    key: string;
    resolved: string;
    vaultDir: string;
  }

  /** 失敗の戻り値。 */
  function failOutput(message: string): OpenConceptThreadOutput {
    return {
      ok: false,
      threadId: null,
      created: false,
      record: "skipped",
      recordError: null,
      message,
    };
  }

  /**
   * 押下時に読む先頭。一覧と同じ `readNoteHead`(上限 `HEAD_BYTES` は `notes.ts` が SSOT。
   * round3 指摘7)。読めなければ null。
   */
  function prepareHead(ctx: NoteContext): string | null {
    return readNoteHead(ctx.resolved) || null;
  }

  /** 直前にここで作ったスレなら、一覧に載っていなくても存在する(round3 指摘4)。 */
  function recentlyCreated(key: string, threadId: string): boolean {
    const mine = createdHere.get(key);
    if (!mine || mine.threadId !== threadId) return false;
    if (Date.now() - mine.at <= CREATED_HERE_TTL_MS) return true;
    createdHere.delete(key);
    return false;
  }

  /**
   * (0) 記録だけ失敗した前回のスレがあれば、作り直さずに記録をやり直す。何も無ければ null。
   * ノートに別のIDが書かれていたら(手で直した)、その判断を優先して控えを捨てる。
   */
  async function retryUnrecorded(
    ctx: NoteContext,
    head: string,
  ): Promise<OpenConceptThreadOutput | null> {
    const { key, resolved, vaultDir } = ctx;
    const retry = unrecordedThreads.get(key);
    if (!retry) return null;
    const boundNow = readThreadKey(head);
    if (boundNow && boundNow !== retry) {
      unrecordedThreads.delete(key);
      return null;
    }
    // ノートに別のスレが既に書かれていた場合(作ったが記録できなかった方=孤児を開かない)は
    // `recordThread` がノートのIDへ差し替えて返す。
    const recorded = await recordThread(resolved, retry, vaultDir, false);
    if (recorded.record !== "pending") unrecordedThreads.delete(key);
    return recorded;
  }

  /**
   * 構想ノートを押したときの処理。**1ノートにつきスレは1本**が不変条件:
   * 0. 前回このノート用に作って記録できなかったスレがあれば、**作らずに記録だけやり直す**。
   * 1. ノートに書かれた候補のうち、生きているスレがあれば**作らずに開く**(`already`)。
   * 2. `thread:` にIDがあるのに生きているスレが無ければ、**作らない**(作っても記録が
   *    `conflict` になり、押すたびに2本目が増えるため)。理由と解き方を返してユーザーに任せる。
   * 3. それ以外は1本作り、`thread:` へ記録する(記録の実装は `server/note-thread.ts` に隔離)。
   */
  async function openConceptThread(
    key: string,
    ctx: PluginHandlerContext,
  ): Promise<OpenConceptThreadOutput> {
    const fail = failOutput;
    const openExisting = (threadId: string): OpenConceptThreadOutput => ({
      ok: true,
      threadId,
      created: false,
      record: "already",
      recordError: null,
      message: "",
    });
    let resolved: string;
    let vaultDir: string;
    try {
      vaultDir = resolveVaultDir();
      // スレを作る**前**に、書いてよいノートかを確かめる(作ってから書けないと分かるのを避ける)。
      resolved = assertWritableConceptNote(key, vaultDir);
    } catch (error) {
      return fail((error as Error).message);
    }

    const ctxOf: NoteContext = { resolved, vaultDir, key };
    const head = prepareHead(ctxOf);
    if (!head) return fail(`ノートを読めません: ${resolved}`);

    const retried = await retryUnrecorded(ctxOf, head);
    if (retried) return retried;

    const fm = parseFrontmatter(head);
    const note = fm ? frontmatterToNote(fm, path.basename(resolved, ".md")) : null;
    const live = await knownAgentIdsFor(ctx.paseo);
    const candidates = [...(note?.threadCandidates ?? []), ...threadIdFromBlockList(head)];

    const existing = resolveThreadId(candidates, live);
    if (existing) return openExisting(existing);

    const bound = readThreadKey(head);
    if (bound && recentlyCreated(key, bound)) return openExisting(bound);
    if (bound && live?.live) {
      // 生存リストまで読めている。このIDのスレは本当に無い(アーカイブ済みなど)。
      return fail(
        `ノートの thread: が指すスレ(${bound})が見つかりません(アーカイブ済みかもしれません)。` +
          "そのスレでよければノートの thread: の行を消すと新しく作ります",
      );
    }
    // 一覧が引けなかっただけかもしれない。開くだけなら害が無いので通す(記録もしない)。
    if (bound) return openExisting(bound);

    if (!live?.live) {
      // 生存一覧を読み切れていない。UUID らしい候補(`thread_id:` / `threads:` だけのノート)が
      // あれば、生きている可能性があるので**作らずに開く**(round2 指摘3: 作ると2本目になる)。
      const uuid = candidates.find((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id));
      if (uuid) return openExisting(uuid);
    }

    if (!canRecordThread(head)) {
      // `thread:` が空で直後がリスト等の形は、1行だけ埋めると YAML が壊れる(記録は必ず
      // conflict)。ここで止めないと**押すたびにスレが1本増える**(round3 指摘1)。
      return fail(
        `ノートの frontmatter に thread: を書ける形がありません(${resolved})。` +
          "frontmatter を整えるとスレを作れます",
      );
    }

    return createAndRecord(ctxOf, ctx, note);
  }

  /** 作成 → 控え → 記録。作成に失敗したときの後始末(完成済みの控えの提示)も含む。 */
  async function createAndRecord(
    ctxOf: NoteContext,
    ctx: PluginHandlerContext,
    note: ReturnType<typeof frontmatterToNote>,
  ): Promise<OpenConceptThreadOutput> {
    const { key, resolved, vaultDir } = ctxOf;
    let threadId: string;
    try {
      threadId = await createConceptThread(ctx, key, resolved, note);
    } catch (error) {
      // 以前の作成が後から完成していた(`rememberUnrecorded` が控えた)なら、それを記録する。
      const late = unrecordedThreads.get(key);
      if (late) return recordThread(resolved, late, vaultDir, true);
      // 待ち切っただけで、作成自体はまだ続いていることがある(round2 指摘2c)。
      // その場合もう一度押すと**作り直さずに**待つ(または完成したIDを記録する)。
      return failOutput(
        `スレを作れません: ${(error as Error).message}` +
          "(作成が続いている場合があります。少し待ってからもう一度押してください。2本目は作りません)",
      );
    }
    // 記録に失敗しても、次の押下で作り直さず記録だけ再試行できるよう控える。
    // 記録できた場合も控える(直後の押下で「見つかりません」と誤報しないため)。
    rememberUnrecorded(key, threadId);
    rememberCreated(key, threadId);
    // 題名が「構想ノート: …」で壁打ちN形式でないため、建てた直後に壁打ち側へ出す印を付ける(失敗しても作成は成功のまま)。
    try {
      markOneThread(resolveConfirmBoxDir(), threadId);
    } catch {
      // 表示の振り分けだけなので握りつぶす
    }
    const recorded = await recordThread(resolved, threadId, vaultDir, true);
    if (recorded.record !== "pending") unrecordedThreads.delete(key);
    return { ...recorded, startError: await probeThreadStart(key) };
  }

  /**
   * 作ったスレの**最初の発話**が失敗していないか、ごく短く見る。作るだけでは
   * 「スレはできたが中身がエラー1行」=押しても開かないように見える失敗が残る
   * (2026-10-23 実機: 受付外モデルで HTTP 400)。見切ったら null(未確認)を返す。
   */
  async function probeThreadStart(key: string): Promise<string | null> {
    const handle = createdHandles.get(key);
    if (!handle) return null;
    try {
      const started = await handle.waitForFinish(START_PROBE_MS).catch((error: unknown) => ({
        status: "error" as const,
        error: (error as Error).message,
      }));
      if (started.status === "timeout") return null;
      if (started.status === "idle") return null;
      if (started.status === "permission") {
        return "スレは作りましたが、最初のターンが承認待ちで止まりました(スレを開いて承認してください)";
      }
      return started.error ?? handle.current()?.lastError ?? "最初のターンが失敗しました";
    } finally {
      if (createdHandles.get(key) === handle) createdHandles.delete(key);
    }
  }

  // ノートの閲覧(読むだけ)。live Vault の中のノートだけを返す。
  server.handle(readNoteRpc, async (input) => {
    const note = readVaultNote(resolveVaultDir(), input.path);
    // 変更履歴(Topos のローカル git)が未設定なら編集させない(履歴なしの上書きはしない)。
    if (!note.editable || historyEnabled()) return note;
    return { ...note, editable: false, editBlock: HISTORY_OFF_MESSAGE, raw: "", version: "" };
  });
  // 既存ノートの編集(競合検知・履歴つき。新規作成・削除・名前変更はしない)。
  server.handle(saveNoteRpc, async (input) => {
    const out = await saveVaultNote(resolveVaultDir(), input.path, input.text, input.base);
    invalidateSidebar();
    return out;
  });
  server.handle(resolveNoteLinkRpc, async (input) =>
    resolveVaultLink(resolveVaultDir(), input.from, input.target),
  );

  // 連打対策: 同じノートの作成は1本に畳む(記録まで終わった後の分は上の `already` が受ける)。
  const opening = new Map<string, Promise<OpenConceptThreadOutput>>();

  server.handle(openConceptThreadRpc, async (input, ctx) => {
    const key = path.resolve(input.path);
    const inflight = opening.get(key);
    if (inflight) return inflight;
    // 想定外の例外でも、押した人に理由の文面が届くようにする(無言の失敗を作らない)。
    const task = openConceptThread(key, ctx)
      .catch(
        (error: unknown): OpenConceptThreadOutput => ({
          ok: false,
          threadId: null,
          created: false,
          record: "skipped",
          recordError: null,
          message: `スレを開けません: ${(error as Error).message}`,
        }),
      )
      .finally(() => {
        if (opening.get(key) === task) opening.delete(key);
      });
    opening.set(key, task);
    return task;
  });

  server.handle(cardChatAskRpc, async (input) => {
    try {
      const dir = resolveConfirmBoxDir();
      const target = { id: input.id, key: input.key };
      const asked = askFromPane(
        dir,
        target,
        input.text,
        input.target,
        Date.now(),
        input.queued === true,
      );
      // 取り下げたカードで代わりが無ければ、台帳には書かず**総司令塔の受け箱へ回す**(2026-11-22 出口レビュー指摘4)。
      if (!asked.ok && asked.hidden && !asked.replacedBy) {
        return await forwardHiddenQuestion(dir, target, input.text);
      }
      return asked;
    } catch (error) {
      return { ok: false, message: sendErrorNotice(error) };
    }
  });

  // カードからのユーザー発言は、投函元へすぐ送らず受け箱(通知まとめ)へ溜める(2026-11-08 ユーザー指示)。
  // 溜められないときは ok:false を返し、画面は従来どおり今すぐ送る。
  // **溜まった時だけ**台帳へ `queued` を追記する(先に立てると、直接送信へ倒れた質問が
  // 催促・詫びの対象から永久に外れる。2026-11-08 出口レビュー指摘1)。
  server.handle(cardChatEnqueueRpc, async (input) => {
    const ok = await enqueueFromPane({ dest: input.dest, text: input.text });
    if (ok && input.replyId && input.id) {
      try {
        markQueuedFromPane(resolveConfirmBoxDir(), { id: input.id, key: input.key }, input.replyId);
      } catch {
        // 印を残せなくても溜まっている。催促が1回多く飛ぶ側に倒れるだけで、届かない経路は作らない。
      }
    }
    return { ok };
  });

  server.handle(cardChatSilentSendRpc, async (input) => ({
    ok: await silentSendFromPane({ dest: input.dest, text: input.text }),
  }));

  server.handle(cardChatCancelRpc, async (input) => {
    try {
      return {
        ok: cancelFromPane(resolveConfirmBoxDir(), { id: input.id, key: input.key }, input.replyId),
      };
    } catch {
      return { ok: false };
    }
  });

  // 報告タブ。保存は reports.jsonl(登録は scripts/report_inbox.py)と report_reads.jsonl(既読)。
  function safeUnreadReports(): number {
    try {
      return countUnreadReports(resolveConfirmBoxDir());
    } catch {
      return 0;
    }
  }

  server.handle(reportsListRpc, async (_input, ctx) => {
    const dir = resolveConfirmBoxDir();
    let names = new Map<string, string>();
    try {
      names = new Map((await readLiveThreads(ctx, dir)).map((t) => [t.agentId, t.title]));
    } catch {
      // 名前が引けなくても一覧は出す(登録時の名前か汎用名。内部IDは出さない)
    }
    // 完了したカードの報告は既定の一覧に出さない(消さない。画面の「完了も表示」で開ける)。
    // 結び付けは投函時に渡された公開URLの完全一致(shared/card-report.ts)。
    let done = new Set<string>();
    try {
      done = completedReportUrls(readConfirmBox(dir).items);
    } catch {
      // 箱が読めなくても報告一覧は出す(完了の印だけ付かない)
    }
    const reports = listReports(dir).map((r) => ({
      id: r.id,
      ts: r.ts,
      title: r.title,
      path: r.path,
      url: r.url,
      agentId: r.agentId,
      agentName: r.agentName || (r.agentId ? (names.get(r.agentId) ?? "報告元のスレ") : ""),
      unread: r.unread,
      completed: r.url !== "" && done.has(r.url),
    }));
    return { reports, unread: reports.filter((r) => r.unread).length };
  });

  server.handle(reportsOpenRpc, async (input) => {
    try {
      const dir = resolveConfirmBoxDir();
      const row = readReportRows(dir).find((r) => r.id === input.id);
      if (!row) return { ok: false, message: "この報告は見つかりません", markdown: "" };
      const body = readReportBody(row);
      if (body.ok) markReportRead(dir, row.id);
      return body;
    } catch (error) {
      return { ok: false, message: `開けません: ${(error as Error).message}`, markdown: "" };
    }
  });

  server.handle(reportsAckAllRpc, async () => {
    try {
      const n = markAllReportsRead(resolveConfirmBoxDir());
      return { ok: true, message: `報告 ${n}件を既読にしました` };
    } catch (error) {
      return { ok: false, message: `記録できません: ${(error as Error).message}` };
    }
  });

  server.handle(reportsImageRpc, async (input) => readReportImage(input.path));

  server.handle(reportsCommentRpc, async (input) => {
    try {
      return commentOnReport(resolveConfirmBoxDir(), input.id, input.text);
    } catch (error) {
      return { ok: false, message: sendErrorNotice(error) };
    }
  });

  server.handle(cardChatSayRpc, async (input) => {
    try {
      return sayToCard(resolveConfirmBoxDir(), { id: input.id, key: input.key }, input.text);
    } catch (error) {
      return { ok: false, message: sendErrorNotice(error) };
    }
  });

  // 返事を画面で見た印。一覧の未読(💬 返事が届きました)が次の取得から消える。
  server.handle(cardChatSeenRpc, async (input) => {
    try {
      return { ok: markSeen(resolveConfirmBoxDir(), { id: input.id, key: input.key }) };
    } catch {
      // 書けなくても印が残るだけ(次の取得でまた未読として出る)。送信は止めない。
      return { ok: false };
    }
  });

  return () => {
    disposed = true;
    autoAsk?.stop();
    autoAsk = null;
  };
}

/** 生存スレの索引。`live: false` はデーモンの一覧を読み切れていない(「無い」と断定できない)。 */
type LiveThreadIndex = Set<string> & { live?: boolean };

/** 生存スレ一覧を辿るページ数の上限(1ページ200件。届かなければ (1) へ縮退する)。 */
const LIVE_THREAD_PAGES_MAX = 25;
/** スレ作成の待ち上限(秒)。超えたら諦めるが、後から届いたIDは記録に回す。 */
const CREATE_TIMEOUT_MS = 60_000;
/** 前回諦めた作成がまだ続いているとき、次の押下が待つ時間。過ぎたら「作成中」と返す。 */
const PENDING_RETRY_WAIT_MS = 5_000;

/**
 * 深掘りスレを置く作業ディレクトリ。Paseo 本体の新規スレは「最後に使ったワークスペース」を
 * 既定にするが、その選択は端末側にあり插件からは読めない。読めるようになるまでは決まった場所
 * (`~/repos/_coordinator-spawned`、無ければホーム)に置く。`TOPOS_CONCEPT_THREAD_CWD` で差し替え可。
 */
/** 決定の記録後にユーザーへ返す1行。 */
function decideMessage(
  input: { key: string; chosen: string | null },
  reject: boolean,
  commentedDone: boolean,
  noteNote: string,
): string {
  if (reject) return `却下しました(${input.key})${noteNote}`;
  if (commentedDone) {
    return `記録しました(${input.key} → 選択なし。コメントあり=承認ではありません)${noteNote}`;
  }
  return `記録しました(${input.key} → ${input.chosen ?? "選択なし"})${noteNote}`;
}

/**
 * 選択肢を選ばない「完了」(reason が「完了」ちょうど)で、コメント/出し直しの返信が付いたあとか。
 * 付いたあとなら承認ではない。決定行の reason は従来どおり「完了」のまま、`close_kind` と回答文で区別する。
 * 読めないときは true(承認と読ませない側へ倒す)。完了そのものは止めない。
 */
function isCommentedDone(input: { key: string; chosen: string | null; reason: string }): boolean {
  if (input.chosen !== null || input.reason.trim() !== DONE_REASON) return false;
  try {
    const dir = resolveConfirmBoxDir();
    const row = readConfirmBox(dir).items.find((i) => i.key === input.key);
    return cardHasCommentOrRedoReply(dir, { id: row?.id ?? "", key: input.key });
  } catch {
    // 読めないときは承認と読ませない側へ倒す(完了そのものは止めない。出口レビュー指摘2)
    return true;
  }
}

/** 決定行へ足す `close_kind`(選択肢を選んだ回には付けない)。 */
function closeKindField(
  reject: boolean,
  commentedDone: boolean,
): { closeKind?: "reject" | "done_commented" } {
  if (reject) return { closeKind: "reject" };
  return commentedDone ? { closeKind: "done_commented" } : {};
}

/** 箱側の行を claim しているノートを却下(superseded)にする。claim が無ければ ""。 */
function rejectClaimingNote(key: string, reason: string): string {
  const noteKey = readVaultDecisions().claimedBy[key];
  if (!noteKey) return "";
  const file = answerVaultDecision({
    key: noteKey,
    chosenId: null,
    chosenLabel: null,
    reason,
    reject: true,
  });
  return `・ノート更新 ${file.split("/").pop()}`;
}

/** 箱側の行(画像つき・UFC)への回答で、claim しているノートも閉じる。閉じたら応答に添える文言、閉じなければ ""。 */
function answerClaimingNoteForBoxRow(
  key: string,
  chosen: string | null,
  reason: string,
  reject: boolean,
): string {
  // ノートを閉じるのは副作用。失敗しても箱側の回答(正本)は止めない。
  try {
    if (reject) return rejectClaimingNote(key, reason);
    const boxItem = readConfirmBox(resolveConfirmBoxDir()).items.find((i) => i.key === key);
    const label = boxItem?.options.find((o) => o.id === chosen)?.label ?? null;
    const keepBoxRow = !!boxItem && boxItem.kind === "box" && keepsBoxRow(boxItem);
    const file = answerClaimingNote(key, keepBoxRow, chosen, label, reason);
    return file ? `・ノート更新 ${file.split("/").pop()}` : "";
  } catch {
    return "・ノートは閉じられませんでした(箱側の回答は記録します)";
  }
}

function conceptThreadCwd(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.TOPOS_CONCEPT_THREAD_CWD?.trim();
  if (configured) return configured;
  const spawned = path.join(os.homedir(), "repos", "_coordinator-spawned");
  try {
    if (fs.statSync(spawned).isDirectory()) return spawned;
  } catch {
    // 無ければホーム
  }
  return os.homedir();
}

/** スレの題名(サイドバーに出る)。 */
function conceptThreadTitle(title: string): string {
  const t = title.replace(/\s+/g, " ").trim();
  return (t.length > 120 ? `${t.slice(0, 119)}…` : t) || "構想";
}

/** 深掘りスレの最初の発話(壁打ち開始)。ノートの1行結論があれば起点にする。 */
function conceptThreadPrompt(conclusion: string, notePath: string): string {
  const lines = ["この構想ノートの深掘り(壁打ち)を始めます。", `ノート: ${notePath}`];
  if (conclusion) lines.push(`いまの1行結論: ${conclusion}`);
  lines.push("まずこの構想の要点と、決まっていない点・分岐する選択肢を整理して提示してください。");
  return lines.join("\n");
}
