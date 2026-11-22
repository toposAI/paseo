/**
 * 取り下げた(hide された)カードは、チャット欄ごと画面から消える(2026-11-22)。
 *
 * 発端: ユーザー「このカード畳まれてないよ」→ 総司令塔が hide したのに、そのカードの
 * チャット欄が開いたまま残り、送った発言がそこに溜まっていた。原因は箱の畳み(一覧)だけが
 * hide を尊重し、チャット欄の側(`cardExists` / `readCardChat` / 送信)は hide を見ていなかったこと。
 *
 * ここで固定するのは、その噛み合わせ:
 * - hide したカードは `cardExists`=false・`readCardChat`=[]・送信を断る(`unhide` で戻る)
 * - 代わりに作ったカード(同じ key / `<key>-…` / `reissued_from`)を返す
 * - 画像つきのカードは投函した画像が台帳から引ける(=「画像が出ない」の機械的な回帰試験)
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  askFromPane,
  cardExists,
  forwardHiddenQuestion,
  hiddenRefusal,
  hiddenReplacement,
  readCardChat,
  resetBoxRowsCache,
  sayToCard,
} from "./cardchat.ts";
import { foldBoxEvents } from "./box.ts";
import { readItemImage } from "./item-images.ts";

const dirs: string[] = [];

function newDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hidden-card-"));
  dirs.push(dir);
  resetBoxRowsCache();
  return dir;
}

function append(dir: string, row: Record<string, unknown>): void {
  const file = `events-${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, "0")}.jsonl`;
  fs.appendFileSync(path.join(dir, file), `${JSON.stringify(row)}\n`, { encoding: "utf-8" });
  resetBoxRowsCache();
}

function item(dir: string, id: string, key: string, extra: Record<string, unknown> = {}): void {
  append(dir, {
    t: "item",
    ts: Date.now(),
    id,
    key,
    subject: `件名 ${id}`,
    judgment: true,
    ...extra,
  });
}

function chat(dir: string, id: string, key: string, question: string): void {
  append(dir, {
    t: "chat",
    id,
    key,
    ts: Date.now(),
    question,
    client_message_id: `cbui-${id}-1`,
    source: "pane",
  });
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  resetBoxRowsCache();
});

describe("hide したカードのチャット欄", () => {
  it("hide したら在りもしない・読めもしない・送っても断る。unhide で戻る", () => {
    const dir = newDir();
    item(dir, "a1", "topic-1");
    chat(dir, "a1", "topic-1", "この件どうする?");
    assert.equal(cardExists(dir, { id: "a1", key: "topic-1" }), true);
    assert.ok(readCardChat(dir, { id: "a1", key: "topic-1" }).length > 0);

    append(dir, { t: "hide", id: "a1", ts: Date.now(), by: "total_commander", reason: "作り直し" });
    assert.equal(cardExists(dir, { id: "a1", key: "topic-1" }), false);
    assert.deepEqual(readCardChat(dir, { id: "a1", key: "topic-1" }), []);
    assert.equal(sayToCard(dir, { id: "a1", key: "topic-1" }, "まだ生きてる?").ok, false);
    const asked = askFromPane(dir, { id: "a1", key: "topic-1" }, "まだ生きてる?", "agent-x");
    assert.equal(asked.ok, false);
    assert.match(asked.message, /取り下げ済み/);
    const file = fs.readdirSync(dir).find((n) => /^events-\d{6}\.jsonl$/.test(n)) as string;
    assert.ok(!fs.readFileSync(path.join(dir, file), "utf-8").includes("まだ生きてる?"));

    append(dir, { t: "unhide", id: "a1", ts: Date.now() });
    assert.equal(cardExists(dir, { id: "a1", key: "topic-1" }), true);
  });

  it("key だけで指した欄(スレ側の id)でも hide を見る", () => {
    const dir = newDir();
    item(dir, "a2", "k2");
    append(dir, { t: "hide", id: "a2", ts: Date.now() });
    assert.equal(cardExists(dir, { id: "", key: "k2" }), false);
  });

  it("hide は追記順の後勝ち(hide → unhide → hide なら隠れたまま)", () => {
    const dir = newDir();
    item(dir, "a3", "k3");
    append(dir, { t: "hide", id: "a3", ts: 1 });
    append(dir, { t: "unhide", id: "a3", ts: 2 });
    append(dir, { t: "hide", id: "a3", ts: 3 });
    assert.equal(cardExists(dir, { id: "a3", key: "k3" }), false);
  });

  it("取り下げていないカードは代わりを持たない(hiddenReplacement=undefined)", () => {
    const dir = newDir();
    item(dir, "a4", "k4");
    assert.equal(hiddenReplacement(dir, { id: "a4", key: "k4" }), undefined);
  });

  it("代わりを作ったカード(`<旧key>-<id先頭>` の key)を返し、案内にも入れる", () => {
    const dir = newDir();
    // 2026-11-21 の実例: 154abc(画像なし)→ 579d(key が `…-040b128e`)。hide だけが付いていた。
    item(dir, "old1", "ui-waiting-summary-20261121-0");
    item(dir, "new1", "ui-waiting-summary-20261121-0-040b128e");
    append(dir, { t: "hide", id: "old1", ts: Date.now() });
    assert.equal(
      hiddenReplacement(dir, { id: "old1", key: "ui-waiting-summary-20261121-0" }),
      "new1",
    );
    assert.match(hiddenRefusal("new1"), /new1/);
    // 代わりが無ければ、総司令塔が受け取ると伝える。
    assert.match(hiddenRefusal(null), /受け箱へ回します/);
  });

  it("key を渡されなくても(画面の ?card= は id だけ)、カード自身の key から代わりを引く", () => {
    const dir = newDir();
    item(dir, "old9", "ui-waiting-summary-20261121-0");
    item(dir, "new9", "ui-waiting-summary-20261121-0-040b128e");
    append(dir, { t: "hide", id: "old9", ts: Date.now() });
    assert.equal(hiddenReplacement(dir, { id: "old9" }), "new9");
  });

  it("reissued_from でも代わりを引く(先に作られたものより reissued_from を優先)", () => {
    const dir = newDir();
    item(dir, "old2", "k5");
    item(dir, "other", "k5-x1"); // key 接頭辞で拾えるが reissued_from ではない
    item(dir, "re2", "k6", { reissued_from: "old2" });
    append(dir, { t: "hide", id: "old2", ts: Date.now() });
    assert.equal(hiddenReplacement(dir, { id: "old2", key: "k5" }), "re2");
  });

  it("代わりも取り下げられていたら、代わりにしない", () => {
    const dir = newDir();
    item(dir, "old3", "k7");
    append(dir, { t: "hide", id: "old3", ts: 0 }); // 旧カードより後ろに代わりを作る
    item(dir, "new3", "k7-abc");
    append(dir, { t: "hide", id: "new3", ts: 1 });
    assert.equal(hiddenReplacement(dir, { id: "old3", key: "k7" }), null);
  });

  it("同じ key で作り直したカードは、旧カードを取り下げても隠れ扱いにしない", () => {
    const dir = newDir();
    item(dir, "old8", "k8");
    item(dir, "new8", "k8");
    append(dir, { t: "hide", id: "old8", ts: Date.now() });
    // 旧カードは取り下げ済み。
    assert.equal(cardExists(dir, { id: "old8", key: "k8" }), false);
    assert.equal(hiddenReplacement(dir, { id: "old8", key: "k8" }), "new8");
    // 新カード(key も同じ)は生きている: 送信も通る(出口レビュー指摘2)。
    assert.equal(cardExists(dir, { id: "new8", key: "k8" }), true);
    assert.equal(hiddenReplacement(dir, { id: "new8", key: "k8" }), undefined);
    assert.equal(askFromPane(dir, { id: "new8", key: "k8" }, "新しい方です", "agent-x").ok, true);
  });

  it("key だけで指した欄は、その key の item がすべて隠れている時だけ取り下げ扱い", () => {
    const dir = newDir();
    item(dir, "k9a", "k9");
    item(dir, "k9b", "k9");
    append(dir, { t: "hide", id: "k9a", ts: Date.now() });
    assert.equal(cardExists(dir, { id: "", key: "k9" }), true);
    append(dir, { t: "hide", id: "k9b", ts: Date.now() });
    assert.equal(cardExists(dir, { id: "", key: "k9" }), false);
  });

  it("代わりには旧カードより前に出たカードを選ばない(接頭辞の拾い違い)", () => {
    const dir = newDir();
    item(dir, "early", "k10-old");
    item(dir, "old10", "k10");
    append(dir, { t: "hide", id: "old10", ts: Date.now() });
    assert.equal(hiddenReplacement(dir, { id: "old10", key: "k10" }), null);
  });
});

describe("取り下げたカード(代わり無し)の発言は総司令塔の受け箱へ", () => {
  it("積めた時だけ ok。本文にカードの id と件名・発言が入る", async () => {
    const dir = newDir();
    item(dir, "h1", "kh1", { subject: "まとめカード" });
    append(dir, { t: "hide", id: "h1", ts: Date.now() });
    const sent: { dest: string; text: string }[] = [];
    const got = await forwardHiddenQuestion(dir, { id: "h1" }, "画像が出てない", {
      readCoordinator: () => "c153ffd0-7509-4e21-adb2-86ef22f10c82",
      enqueue: async (input) => {
        sent.push(input);
        return true;
      },
    });
    assert.equal(got.ok, true);
    assert.match(got.message, /総司令塔の受け箱へ回しました/);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].dest, "c153ffd0-7509-4e21-adb2-86ef22f10c82");
    assert.match(sent[0].text, /h1/);
    assert.match(sent[0].text, /まとめカード/);
    assert.match(sent[0].text, /画像が出てない/);
    // 迷子になるので台帳には書かない。
    const file = fs.readdirSync(dir).find((n) => /^events-\d{6}\.jsonl$/.test(n)) as string;
    assert.ok(!fs.readFileSync(path.join(dir, file), "utf-8").includes("画像が出てない"));
  });

  it("受け箱へ積めなければ「回しました」と言わない(ok:false)", async () => {
    const dir = newDir();
    item(dir, "h2", "kh2");
    append(dir, { t: "hide", id: "h2", ts: Date.now() });
    const got = await forwardHiddenQuestion(dir, { id: "h2" }, "どうする?", {
      readCoordinator: () => "c153ffd0-7509-4e21-adb2-86ef22f10c82",
      enqueue: async () => false,
    });
    assert.equal(got.ok, false);
    assert.doesNotMatch(got.message, /回しました/);
  });

  it("総司令塔の宛先が読めなければ送らない(積み先を推測しない)", async () => {
    const dir = newDir();
    item(dir, "h3", "kh3");
    append(dir, { t: "hide", id: "h3", ts: Date.now() });
    let called = 0;
    const got = await forwardHiddenQuestion(dir, { id: "h3" }, "どうする?", {
      readCoordinator: () => null,
      enqueue: async () => {
        called += 1;
        return true;
      },
    });
    assert.equal(got.ok, false);
    assert.equal(called, 0);
  });
});

describe("画像つきカード(「画像が出ない」の回帰試験)", () => {
  it("投函した全部の画像が台帳から引ける・一覧でも隠されていない", () => {
    const dir = newDir();
    const png = Buffer.from("photo-bytes").toString("base64");
    item(dir, "img1", "k-img", {
      images: [
        { data: png, mimeType: "image/png" },
        { data: png, mimeType: "image/png" },
      ],
      image_captions: ["1枚目", "2枚目"],
    });
    const got = readItemImage(dir, "img1", 0);
    assert.equal(got?.data, png);
    assert.equal(readItemImage(dir, "img1", 1)?.data, png);

    // 一覧(畳み)にも画像の欄が載る: 一覧に載っているカードの画像が引けること=画面に出せること。
    const rows = fs
      .readFileSync(path.join(dir, fs.readdirSync(dir)[0]), "utf-8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    const folded = foldBoxEvents(rows);
    const shown = folded.get("img1");
    assert.equal(shown?.images?.length, 2);
  });
});
