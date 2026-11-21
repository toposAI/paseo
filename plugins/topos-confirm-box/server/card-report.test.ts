/** カードの背景→報告を開く / 完了した報告を一覧に残さない の試験(2026-11-08、束C)。
 *
 * ユーザー原文:
 * - 「確認箱の背景押したらこの報告をひらけばいいのでは？」(ui-37343746dd)
 * - 完了した報告は一覧に残さない(消さない。開けば見える)
 *
 * ねらい:
 * 1. 投函時に渡された報告のURL(`report_url`)がカードに載る。載せてよいのは https の2000字まで
 *    (書き込み側の `notify_box.deposit` と同じ条件)。載せないURLは押しても開かない。
 * 2. カードの背景の押下は、報告のURLがあるカードだけ発火する。カード内のボタン・チャット欄は
 *    自前の押下を受け取るので、背景の押下にはならない(押せる範囲の固定)。
 * 3. 完了(決定済み)のカードの報告は既定の一覧に出さない。消さないので「完了も表示」で開ける。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { readConfirmBox, reportUrlField } from "./box.js";
import { eventsFileName } from "./ack.js";
import {
  completedReportUrls,
  findReportByUrl,
  isReportVisible,
  reportUrlOf,
} from "../shared/card-report.js";

const HTTPS = "https://example.tailnet.ts.net:8445/m.html#vault=x";

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "cb-card-report-"));
}

function append(dir: string, record: Record<string, unknown>): void {
  fs.appendFileSync(
    path.join(dir, eventsFileName(Date.now())),
    `${JSON.stringify(record)}\n`,
    "utf8",
  );
}

/** 試験の対象ソース(画面側は DOM を持たないので、押せる範囲はソースで固定する)。 */
function source(rel: string): string {
  return fs.readFileSync(new URL(rel, import.meta.url), "utf8");
}

test("投函された報告のURLがカードに載る(https だけ)", () => {
  const dir = tmpDir();
  append(dir, { t: "item", id: "r1", ts: 1, subject: "件名", report_url: HTTPS });
  append(dir, { t: "item", id: "r2", ts: 2, subject: "件名", report_url: "http://example/x" });

  const items = readConfirmBox(dir).items;
  assert.equal(items.find((i) => i.id === "r1")?.reportUrl, HTTPS);
  // 平文の http は載せない(押しても開けないURLを出さない)
  assert.equal(items.find((i) => i.id === "r2")?.reportUrl, undefined);
});

test("reportUrlField は前後の空白を落とし、長すぎるURLと文字列以外は載せない", () => {
  assert.deepEqual(reportUrlField(`  ${HTTPS}  `), { reportUrl: HTTPS });
  assert.deepEqual(reportUrlField(`https://example/${"a".repeat(2000)}`), {});
  assert.deepEqual(reportUrlField(42), {});
  assert.deepEqual(reportUrlField(undefined), {});
  assert.deepEqual(reportUrlField(""), {});
});

test("reportUrlOf は http と空を開かない扱いにする", () => {
  assert.equal(reportUrlOf({ reportUrl: HTTPS }), HTTPS);
  assert.equal(reportUrlOf({ reportUrl: "  " }), "");
  assert.equal(reportUrlOf({ reportUrl: "http://example/x" }), "");
  assert.equal(reportUrlOf({}), "");
});

test("カードと報告は公開URLの完全一致で結ぶ(前方一致では結ばない)", () => {
  const rows = [
    { url: HTTPS, title: "本命" },
    { url: `${HTTPS}2`, title: "別物" },
  ];
  assert.equal(findReportByUrl(rows, HTTPS)?.title, "本命");
  assert.equal(findReportByUrl(rows, `${HTTPS}2`)?.title, "別物");
  assert.equal(findReportByUrl(rows, ` ${HTTPS} `)?.title, "本命");
  assert.equal(findReportByUrl(rows, ""), undefined);
  assert.equal(findReportByUrl(rows, "https://example/none"), undefined);
});

test("完了(決定済み)のカードの報告だけを「完了」に数える", () => {
  const done = completedReportUrls([
    { state: "approved", reportUrl: HTTPS },
    { state: "read", reportUrl: "https://example/b" },
    { state: "approved", reportUrl: "http://example/c" },
    { state: "approved" },
  ]);
  assert.deepEqual([...done], [HTTPS]);
});

test("完了した報告は既定の一覧に出さず、「完了も表示」で出す(未読の絞り込みとも重ねる)", () => {
  const row = { unread: true, completed: true };
  assert.equal(isReportVisible(row, { showRead: false, showCompleted: false }), false);
  assert.equal(isReportVisible(row, { showRead: true, showCompleted: false }), false);
  assert.equal(isReportVisible(row, { showRead: false, showCompleted: true }), true);
  // 既読の絞り込みは従来どおり(完了を出していても、既読は未読だけの表示では出さない)
  assert.equal(
    isReportVisible({ unread: false, completed: true }, { showRead: false, showCompleted: true }),
    false,
  );
  // 未完了の未読は今までどおり出る
  assert.equal(
    isReportVisible({ unread: true, completed: false }, { showRead: false, showCompleted: false }),
    true,
  );
});

test("画面: カードの背景は報告のURLがあるカードだけ押せて、押すと報告を開く", () => {
  const card = source("../client/ConfirmBoxView.tsx");
  // カードの枠そのものが押せる面(余白=padding がそのまま当たり判定になる)
  assert.match(card, /testID="card-report-background"/);
  assert.match(card, /onPress=\{showReport \? onReport : undefined\}/);
  // URLが無いカードは押しても何も起きない
  assert.match(card, /showReport=\{!!reportUrl\}/);
  // disabled を渡すと react-native-web が中身を pointer-events:none にしてボタンまで死ぬ(6203a53)
  const shell = card.slice(card.indexOf("function CardShell"));
  assert.doesNotMatch(shell.slice(0, shell.indexOf("function ", 10)), /^\s+disabled[=\s]/m);
  // 押したら「報告」タブと同じ全文(本文・画像・報告元へのコメント)を開く
  assert.match(card, /<ReportViewer report=\{reportRow\}/);
  assert.match(card, /const row = findReportByUrl\(res\.reports, url\)/);
  // 一覧から引けなかった報告は、外部で開くボタンを重ねて出す(押しても無反応にしない)。
  // 非同期を挟んだ window.open は iPhone で黙って止められるので、押下から直接は開かない。
  assert.match(card, /setReportFallbackUrl\(url\)/);
  assert.match(card, /testID="card-report-fallback-open"/);
  assert.match(card, /const openFallbackUrl = useCallback/);
  assert.match(card, /void Linking\.openURL\(url\)\.catch/);
  // 押下の直後に外部で開こうとしていない(await の後に openURL を置かない)
  const openFn = card.slice(card.indexOf("const openCardReport"));
  const body = openFn.slice(0, openFn.indexOf("const closeCardReport"));
  assert.doesNotMatch(body, /await Linking\.openURL/);
});

test("画面: カード内のボタンとチャット欄は自前の押下を持ち、背景の押下にしない", () => {
  const card = source("../client/ConfirmBoxView.tsx");
  // カード内のボタンは今までどおり自分の onPress を持つ(入れ子の押下は手前が受け取る)
  for (const label of ["▶ 背景", "▶ 会話", "✕ 却下"]) {
    assert.ok(card.includes(label), `${label} のボタンが消えている`);
  }
  // 完了の見出しは doneLabel が組み立てる(溜めたコメント数を出すため。2026-11-21 に文字列直書きから変更)。
  assert.match(card, /\{doneLabel\(imgComments\.saved\.length, "✓ "\)\}/);
  assert.match(card, /onPress=\{toggleBg\}/);
  assert.match(card, /onPress=\{openPane\}/);
  assert.match(card, /onPress=\{completePress\}/);
  assert.match(card, /onPress=\{reject\}/);
  // 件名の押下も今までどおり展開(背景の報告を開くほうへは渡さない)
  assert.match(card, /onPress=\{headerPress\}/);
  // チャット欄はカードの外(右ペイン/全画面)に置く。カードの背景の押下には入らない。
  assert.match(card, /<SplitLayout styles=\{s\} compact=\{compact\} pane=\{paneEl\}>/);
});

test("画面: 完了した報告は既定で隠し、「完了も表示」で出す", () => {
  const view = source("../client/ReportsView.tsx");
  assert.match(view, /isReportVisible\(r, \{ showRead, showCompleted: showDone \}\)/);
  assert.match(view, /showDone \? "完了を隠す" : "完了も表示"/);
  assert.match(view, /const done = \(reports \?\? \[\]\)\.filter\(\(r\) => r\.completed\)\.length/);
  // 空のときの文言も「完了しかない」と「未読が無い」を言い分ける
  assert.match(view, /未完了の報告はありません/);
});

test("サーバー: 報告一覧の各行に「完了」の印を付ける(カードの公開URLと突き合わせ)", () => {
  const server = source("../index.server.ts");
  assert.match(server, /completedReportUrls\(readConfirmBox\(dir\)\.items\)/);
  assert.match(server, /completed: r\.url !== "" && done\.has\(r\.url\)/);
});
