/**
 * 「ぼくの指示」を PC の右カラムに常時出す配線の形の回帰ガード
 * (2026-10-30 08:18 ユーザー(確認箱)「右側に一覧(PCは常時・iPhoneはボタンで開閉)で作る」)。
 *
 * 描画の実体は React Native なので `node --test` では動かせない。**ソースの形**を機械的に検査する
 * (`open-agent-right-column.test.ts` と同じ方式)。実際に出るかは実機確認(browser-op)で担保する。
 * ホスト側(自動で出す仕組み・右カラムの置き方)は `packages/app` の vitest で検査する。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const clientSource = readFileSync(join(root, "index.client.tsx"), "utf8");
const panelSource = readFileSync(join(root, "client", "WindowBInstructions.tsx"), "utf8");
const sharedSource = readFileSync(join(root, "shared", "windowb-instructions.ts"), "utf8");

test("窓口Bのスレを開いたら自動で出す指定と、右カラムに置ける指定が揃っている", () => {
  const start = clientSource.indexOf("function registerWindowBPanel");
  assert.ok(start >= 0, "addWorkspacePanel に「指示一覧」の面板がある");
  const body = clientSource.slice(start, clientSource.indexOf("});", start));
  assert.match(body, /locations: \["workspace", "right"\]/, "右カラムに置ける");
  assert.match(body, /agentId\s*\n/, "解決したIDを覚えてから分岐する(未解決の空では付けない)");
  assert.match(
    body,
    /autoOpen: \{ whenAgentIds: \[agentId\], edgeSwipe: true \}/,
    "窓口Bのスレのときだけ自動で出す(解決したID)",
  );
  // 2026-10-30: 右端スワイプと会話の上の帯も、窓口Bのスレだけを指す。
  assert.match(body, /edgeSwipe: true/, "狭い画面の右端スワイプで開く");
  assert.match(body, /band: \{ whenAgentIds: \[agentId\], Component: WindowBBand \}/);
  assert.match(
    body,
    /\.\.\.\(agentId[\s\S]*?: \{\}\)/,
    "ID未解決のときは autoOpen/band を付けない(ホストは空IDで throw する)",
  );
  // スレID は直書きしない。サーバーが役の登録を読む(shared/windowb-instructions.ts に定数は無い)。
  assert.doesNotMatch(sharedSource, /WINDOW_B_AGENT_ID\s*=/);
  assert.doesNotMatch(sharedSource, /c153ffd0-7509-4e21-adb2-86ef22f10c82/);
  assert.match(clientSource, /windowBAgentRpc/, "登録解決のRPCを呼ぶ");
});

test("登録のスレが一覧に無いときは理由を分けて出す(純関数へ委譲)", () => {
  assert.match(
    clientSource,
    /searchWindowBWorkspaceInListings\(windowBCandidateIds, listings\)/,
    "巡回結果を純関数へ渡す",
  );
  assert.match(
    clientSource,
    /windowBCandidateIds\.length === 0\) return null/,
    "候補が空なら探索せず登録側の理由を残す(1a)",
  );
  assert.doesNotMatch(clientSource, /pickFromCandidates/, "IDの決定は探索側に一本化(3a)");
  assert.match(clientSource, /windowBSearchNoticeAfter\(/, "探索側の理由を純関数で置き換える");
  assert.match(clientSource, /windowBSearchInFlight/, "進行中の探索は1本を共有する");
  assert.match(
    clientSource,
    /windowBShouldShareSearch\(windowBSearchInFlightGeneration, windowBSearchGeneration\)/,
    "共有するのは世代が同じ探索だけ",
  );
  assert.match(
    clientSource,
    /windowBSearchGeneration/,
    "候補が変わったら古い探索結果を捨てる(世代)",
  );
  assert.match(clientSource, /pages >= 10/, "ページ10回の上限を超えたら確かめられない扱い");
  assert.match(
    clientSource,
    /listings\.push\(await listWindowBHost\(host\)\)/,
    "オンラインでない/引けなかったホストも数える(listWindowBHost から entries: null が返る)",
  );
  // 理由の1行は側欄の補助文と同じ部品か色にする(foregroundMuted)。
  assert.match(clientSource, /theme\.colors\.foregroundMuted/, "理由の1行は薄い色");
  assert.match(clientSource, /setWindowBNotice\(windowBOpenNotice\(\)\)/, "理由を側欄の状態へ移す");
  assert.match(
    clientSource,
    /windowBNotice \? <Text/,
    "理由の1行を側欄へ出す(押して開けないときに見える)",
  );
});

test("iPhone の入口(「指示」ボタン)は残っていて、窓口Bのワークスペースにだけ出る", () => {
  assert.match(clientSource, /const WINDOWB_HEADER_ID = "windowb-instructions"/);
  assert.match(clientSource, /addWindowBHeaderButton\(client, found\)/, "見つけたら足す");
  assert.match(clientSource, /windowBHeaderButtons\.get\(found\)\?\.update\(\{ visible: true \}\)/);
  // 作るときは隠す(他のワークスペースには出さない)。押すと開く。
  const start = clientSource.indexOf("function addWindowBHeaderButton");
  const body = clientSource.slice(start, clientSource.indexOf("\n}\n", start));
  assert.match(body, /visible: false/);
  assert.match(body, /pinned: true/, "「…」に畳まず直接表示する(2026-10-30)");
  assert.match(body, /openWindowBFor\(c, workspaceId/);
  // 開けなかったときは帯・優先順位パネルと同じ toast.error で理由を出す(握りつぶさない)。
  assert.match(
    body,
    /windowBToast\) windowBToast\.error\("指示一覧を開けませんでした"\)/,
    "ヘッダボタンは失敗を toast.error で出す",
  );
  assert.doesNotMatch(body, /=> undefined/, "失敗を握りつぶさない");
  assert.match(
    clientSource,
    /windowBToast = toast/,
    "側欄が取った toast をモジュールに預ける(useToast は React の外で呼べないため)",
  );
  assert.match(
    clientSource,
    /windowBToast === toast\) windowBToast = null/,
    "アンマウント・再実行で預け入れを外す(出口レビュー指摘3)",
  );
  assert.match(
    clientSource,
    /toast unavailable/,
    "toast が預けられていないときも console.warn で残す(無言にしない)",
  );
});

test("一覧の面は、読んだ時刻が15分より前なら上部に目立つ色で「古い表示(時刻)」を出す", () => {
  assert.match(panelSource, /staleNotice\(data, now\)/);
  assert.match(panelSource, /testID="windowb-stale"/);
  assert.match(panelSource, /statusDanger/, "警告色(赤系)で出す");
});

test("タスク台帳の入口は無い(指示一覧へ一本化。ヘッダのボタン・面板・画面・RPC を登録しない)", () => {
  const serverSource = readFileSync(join(root, "index.server.ts"), "utf8");
  for (const src of [clientSource, serverSource]) {
    assert.doesNotMatch(src, /TASK_LEDGER|TaskLedger|taskLedger|task-ledger|タスク台帳/);
  }
  assert.doesNotMatch(clientSource, /ClipboardList/);
});

test("指示一覧のカードは項目ごとの振り先と進み具合(routes)を出す", () => {
  assert.match(panelSource, /routeText\(r\)/);
  assert.match(panelSource, /visibleRoutes\(item\.routes, open\)/);
});
