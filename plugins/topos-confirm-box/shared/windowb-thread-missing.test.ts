/**
 * 窓口候補の選択と「スレが無い」理由を、純関数の入出力で確かめる試験。
 * 配線文字列ではなく動きを見る。判定は集約関数(searchWindowBWorkspaceInListings)へ寄せた(指摘4=4b)。
 * 状態遷移の試験(ア〜エ)は新しい回のレビュー指摘1への直し(登録側/探索側の分離・共有探索・世代)に対応する。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  pickWindowBAgentId,
  searchWindowBWorkspaceInListings,
  windowBDisplayedNotice,
  windowBSearchNoticeAfter,
  windowBShouldShareSearch,
} from "./windowb-instructions.js";

const ID_B = "dd433f11-5201-40f8-b873-c3fbd752fe65";
const ID_F = "96dcd612-0850-4861-9f84-4c9220be92db";
const OTHER = "11111111-2222-3333-4444-555555555555";
const CANDIDATES = [ID_B, ID_F];

test("両方の候補が生きているときは先頭(B.id)を選ぶ", () => {
  assert.equal(pickWindowBAgentId(CANDIDATES, [{ id: ID_F }, { id: ID_B }]), ID_B);
});

test("先頭がアーカイブ済みのときは次を選ぶ", () => {
  assert.equal(
    pickWindowBAgentId(CANDIDATES, [
      { id: ID_B, archivedAt: "2026-12-28T00:00:00.000Z" },
      { id: ID_F },
    ]),
    ID_F,
  );
});

test("一覧に居ない先頭は飛ばして、居る次を選ぶ", () => {
  assert.equal(pickWindowBAgentId(CANDIDATES, [{ id: ID_F }]), ID_F);
  assert.equal(pickWindowBAgentId(CANDIDATES, [{ id: OTHER }]), "");
  assert.equal(pickWindowBAgentId(CANDIDATES, []), "");
  assert.equal(pickWindowBAgentId([], [{ id: ID_B }]), "");
});

test("大文字小文字の差は居ることにする(hostのID表記の揺れ)", () => {
  assert.equal(pickWindowBAgentId(CANDIDATES, [{ id: ID_B.toUpperCase() }]), ID_B);
});

test("巡回集約: 1台目に無く2台目で見つかるときは理由が空(誤った1行を残さない)", () => {
  const r = searchWindowBWorkspaceInListings(CANDIDATES, [
    { entries: [{ id: OTHER }] },
    { entries: [{ id: ID_B, workspaceId: "wks_b" }] },
  ]);
  assert.equal(r.pickedId, ID_B);
  assert.equal(r.workspaceId, "wks_b");
  assert.equal(r.notice, "");
});

test("巡回集約: オフライン(entries=null)があると断定しない", () => {
  const r = searchWindowBWorkspaceInListings(CANDIDATES, [
    { entries: [{ id: OTHER }] },
    { entries: null },
  ]);
  assert.equal(r.workspaceId, null);
  assert.match(r.notice, /一覧を確かめられないホストがあります/);
  assert.equal(r.pickedId, "");
});

test("巡回集約: 空配列では断定しない、全部引けて無ければ無い", () => {
  assert.match(
    searchWindowBWorkspaceInListings(CANDIDATES, []).notice,
    /一覧を確かめられないホストがあります/,
  );
  const r = searchWindowBWorkspaceInListings(CANDIDATES, [
    { entries: [{ id: OTHER }] },
    { entries: [] },
  ]);
  assert.match(r.notice, /登録のスレが見つかりません/);
});

test("巡回集約: 先頭アーカイブ済みなら次を返す、「無い→断定できない」で1行が置き換わる", () => {
  const a = searchWindowBWorkspaceInListings(CANDIDATES, [
    { entries: [{ id: ID_B, archivedAt: "2026-12-28T00:00:00.000Z", workspaceId: "wks_b" }] },
  ]);
  assert.match(a.notice, /登録のスレが見つかりません/);
  const b = searchWindowBWorkspaceInListings(CANDIDATES, [{ entries: null }]);
  assert.match(b.notice, /一覧を確かめられないホストがあります/);
  assert.notEqual(a.notice, b.notice);
});

test("スレはあるがワークスペースが無いときは専用の1行", () => {
  const r = searchWindowBWorkspaceInListings(CANDIDATES, [{ entries: [{ id: ID_B }] }]);
  assert.equal(r.pickedId, ID_B);
  assert.equal(r.workspaceId, null);
  assert.match(r.notice, /スレのワークスペースがありません/);
});

test("候補が空のとき純関数では断定せず「確かめられない」(配線側が登録側理由を残す)", () => {
  const r = searchWindowBWorkspaceInListings([], [{ entries: [{ id: OTHER }] }]);
  assert.equal(r.pickedId, "");
  assert.match(r.notice, /一覧を確かめられないホストがあります/);
});

// --- 状態遷移 (ア)(イ)(ウ)(エ) ---
// 直す前のコードでは (ア)(イ)(エ) が落ちることを別途確認済み:
// (ア) 単一変数で resolve が理由を消し間引き後の再巡回で消える
// (イ) 探索完了後に alive=false なら画面状態へ移されず出ない
// (エ) 世代が無く古い候補の結果が入り込む

test("(ア) 無い→10秒以内に再巡回→理由が残る(登録側と探索側を分ける)", () => {
  // 1回目: 登録は読めた(登録側は空)、探索で「無い」
  let registration = "";
  let search = windowBSearchNoticeAfter(
    CANDIDATES,
    "",
    searchWindowBWorkspaceInListings(CANDIDATES, [{ entries: [{ id: OTHER }] }]).notice,
  );
  assert.match(windowBDisplayedNotice(registration, search), /登録のスレが見つかりません/);
  // 10秒以内の再巡回: 探索は間引きで飛ばされるが、登録側は読めたままなので探索側が残る
  const searchAfter = windowBSearchNoticeAfter(
    CANDIDATES,
    search,
    windowBDisplayedNotice(registration, search),
  );
  assert.match(windowBDisplayedNotice(registration, searchAfter), /登録のスレが見つかりません/);
  // 登録なしのケース: 登録側の理由が探索側の「確かめられない」で上書きされない
  const regOnly = windowBDisplayedNotice(
    "指示一覧を開けませんでした(窓口の登録がありません)",
    search,
  );
  assert.match(regOnly, /窓口の登録がありません/);
});

test("(イ) 探索が終わる前に効果が再実行→後の巡回で理由が画面に出る", () => {
  // 探索側の理由は状態として残り、後の巡回で表示合成される
  let search = "";
  // 効果が途中で終わっても、探索結果は windowBSearchNoticeAfter を通して残る
  search = windowBSearchNoticeAfter(
    CANDIDATES,
    search,
    "指示一覧を開けませんでした(登録のスレが見つかりません)",
  );
  // 次の巡回: 登録側は空、表示は「登録側 || 探索側」で探索側が出る
  assert.match(windowBDisplayedNotice("", search), /登録のスレが見つかりません/);
});

test("(ウ) 見つかった→理由が消える", () => {
  const found = searchWindowBWorkspaceInListings(CANDIDATES, [
    { entries: [{ id: ID_B, workspaceId: "wks_b" }] },
  ]);
  assert.equal(found.notice, "");
  const after = windowBSearchNoticeAfter(
    CANDIDATES,
    "指示一覧を開けませんでした(登録のスレが見つかりません)",
    found.notice,
  );
  assert.equal(windowBDisplayedNotice("", after), "");
});

test("(エ) 探索中に候補が変わる→古い結果が上書きしない(世代で捨てる形)", () => {
  // クライアント側の世代判定と同じ規則: 世代が違えば結果を反映しない。
  // 純関数側では「候補が空のとき前回の探索理由を保持する」で旧候補の結果の上書きを防ぐ形を確認する。
  const before = "指示一覧を開けませんでした(登録のスレが見つかりません)";
  const after = windowBSearchNoticeAfter([], before, "古い候補での結果");
  assert.equal(after, before);
  // 候補がある新しい巡回は新しい結果で置き換える
  const fresh = windowBSearchNoticeAfter(CANDIDATES, before, "");
  assert.equal(fresh, "");
});

test("(オ) 古い探索が終わる前に候補が変わる→同じ巡回で新しい候補の探索が始まる", async () => {
  // 直す前の共有は世代を見ず古いpromiseを返したため、新しい候補の探索が始まらず null になった。
  // 新しい規則: 世代が同じときだけ共有し、違えば新しい探索を始める。
  assert.equal(windowBShouldShareSearch(1, 1), true, "同じ世代は共有する");
  assert.equal(windowBShouldShareSearch(1, 2), false, "世代が違えば共有しない");
  assert.equal(windowBShouldShareSearch(null, 2), false, "進行中探索が無ければ共有しない");

  // 子司令塔2の試験文の再現: 古い探索が終わる前に候補が変わる→新しい探索が始まり新しいスレが選ばれる。
  // 後から終わった古い探索は何も上書きしない。
  let generation = 1;
  let picked = "";
  let runs = 0;
  const search = (label: string, delayMs: number) => {
    const gen = generation;
    if (
      windowBShouldShareSearch(gen === generation ? gen : null, generation) &&
      runs > 0 &&
      label === "new"
    ) {
      // この分岐は使わない(下の共有判定で制御する)。
    }
    runs += 1;
    return new Promise<string | null>((resolve) => {
      setTimeout(() => {
        if (gen !== generation) return resolve(null);
        picked = label;
        resolve(
          searchWindowBWorkspaceInListings(label === "old" ? [ID_B] : [ID_F], [
            {
              entries: [
                {
                  id: label === "old" ? ID_B : ID_F,
                  workspaceId: label === "old" ? "wks_old" : "wks_new",
                },
              ],
            },
          ]).pickedId,
        );
      }, delayMs);
    });
  };
  let inFlight: Promise<string | null> | null = null;
  let inFlightGen: number | null = null;
  const findShared = (label: string, delayMs: number) => {
    if (inFlight && windowBShouldShareSearch(inFlightGen, generation)) return inFlight;
    const p = search(label, delayMs);
    inFlight = p;
    inFlightGen = generation;
    return p;
  };
  const oldPromise = findShared("old", 30);
  generation = 2; // 候補が変わる(Fへ)
  const newPromise = findShared("new", 5);
  assert.notEqual(newPromise, oldPromise, "世代が違えば別の探索を始める");
  assert.equal(runs, 2, "同じ巡回で新しい候補の探索が始まった");
  assert.equal(await newPromise, ID_F, "新しいスレが選ばれた");
  assert.equal(picked, "new");
  assert.equal(await oldPromise, null, "古い探索は捨てられる");
  assert.equal(picked, "new", "後から終わった古い探索は何も上書きしない");
});
