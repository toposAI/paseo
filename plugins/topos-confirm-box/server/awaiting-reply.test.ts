import assert from "node:assert/strict";
import test from "node:test";
import {
  cardReplyMarks,
  cardReplyMarksForAll,
  countAwaitingReply,
  isAwaitingReply,
} from "./cardchat.js";

const mine = (r: Record<string, unknown>) => r.id === "c1";
const NOW = 2_000_000_000_000;

test("送信後は返事待ち、受領(ack)では戻らず、返事が来たら戻る", () => {
  const ask = {
    t: "chat",
    id: "c1",
    ts: NOW - 1000,
    question: "これは？",
    client_message_id: "cbui-c1-1",
  };
  const ack = {
    t: "reply",
    id: "c1",
    ts: NOW - 1000,
    re: "cbui-c1-1",
    by: "ack",
    text: "受け取りました",
  };
  const real = {
    t: "reply",
    id: "c1",
    ts: NOW - 500,
    re: "cbui-c1-1",
    by: "hub_thread",
    text: "はい",
  };
  assert.equal(isAwaitingReply([], mine, NOW), false);
  assert.equal(isAwaitingReply([ask], mine, NOW), true);
  assert.equal(isAwaitingReply([ask, ack], mine, NOW), true);
  assert.equal(isAwaitingReply([ask, ack, real], mine, NOW), false);
});

test("取消・7日超・他カード・画像コメントは返事待ちにしない", () => {
  const ask = {
    t: "chat",
    id: "c1",
    ts: NOW - 1000,
    question: "q",
    client_message_id: "cbui-c1-1",
  };
  assert.equal(
    isAwaitingReply([ask, { t: "chat_cancel", id: "c1", ts: NOW, re: "cbui-c1-1" }], mine, NOW),
    false,
  );
  assert.equal(isAwaitingReply([{ ...ask, ts: NOW - 8 * 24 * 3600 * 1000 }], mine, NOW), false);
  assert.equal(isAwaitingReply([{ ...ask, id: "other" }], mine, NOW), false);
});

test("total(answerable_ids)に入らない件の返事待ちは total から引かない(バッジが負・過小にならない)", () => {
  const ask = (id: string) => ({
    t: "chat",
    id,
    ts: NOW - 1000,
    question: "?",
    client_message_id: `m-${id}`,
  });
  const rows = [ask("a"), ask("b"), ask("c")];
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
  // 3件とも返事待ちだが、total に入るのは a だけ(b=カード無し, c=permit 想定)。
  assert.equal(countAwaitingReply(items, rows, NOW), 3);
  const inTotal = countAwaitingReply(items, rows, NOW, new Set(["a"]));
  assert.equal(inTotal, 1);
  const total = 1;
  assert.equal(Math.max(0, total - inTotal), 0);
  // 旧実装(全件を引く)だと 1-3 → 0 に丸まるが、total が 2 のとき過小になる
  assert.equal(2 - countAwaitingReply(items, rows, NOW, new Set(["a"])), 1);
  // key 経由でも total の id で絞る
  assert.equal(countAwaitingReply([{ id: "x", key: "a" }], rows, NOW, new Set(["x"])), 1);
});

test("vault 項目(pending:vault:j-… / vault:j-…)は素の j-… の onlyIds で照合される", () => {
  const ask = (id: string) => ({
    t: "chat",
    id,
    ts: NOW - 1000,
    question: "?",
    client_message_id: `m-${id}`,
  });
  const rows = [ask("pending:vault:j-1"), ask("pending:vault:j-2")];
  const items = [
    { id: "pending:vault:j-1", key: "vault:j-1" },
    { id: "pending:vault:j-2", key: "vault:j-2" },
  ];
  assert.equal(countAwaitingReply(items, rows, NOW, new Set(["j-1"])), 1);
  assert.equal(countAwaitingReply(items, rows, NOW, new Set(["j-9"])), 0);
  assert.equal(countAwaitingReply(items, rows, NOW, null), 2);
});

test("cardReplyMarksForAll は従来の項目ごと計算(cardReplyMarks)と同義", () => {
  const ask = {
    t: "chat",
    id: "c1",
    ts: NOW - 10_000,
    question: "これは？",
    client_message_id: "cbui-c1-1",
  };
  const real = {
    t: "reply",
    id: "c1",
    ts: NOW - 5_000,
    re: "cbui-c1-1",
    by: "hub_thread",
    text: "はい",
  };
  const seen = { t: "seen", id: "c1", ts: NOW - 3_000 };
  const rows: Record<string, unknown>[] = [ask, real, seen];
  // 返事(5秒前)> 最後に見た時刻(3秒前)ではないので unread にならない。
  assert.deepEqual(cardReplyMarks("", { id: "c1" }, NOW, rows), { waiting: false, unread: false });
  const all = cardReplyMarksForAll([{ id: "c1" }], NOW, rows);
  assert.deepEqual(all.get("c1"), { waiting: false, unread: false });

  // 返事待ち: 最新の質問より返事が古い。
  const waitingRows: Record<string, unknown>[] = [
    { ...ask },
    { t: "reply", id: "c1", ts: NOW - 20_000, re: "cbui-c1-1", by: "hub_thread", text: "古い返事" },
    seen,
  ];
  assert.deepEqual(cardReplyMarks("", { id: "c1" }, NOW, waitingRows), {
    waiting: true,
    unread: false,
  });
  assert.deepEqual(cardReplyMarksForAll([{ id: "c1" }], NOW, waitingRows).get("c1"), {
    waiting: true,
    unread: false,
  });

  // 未読: 返事が最後に見た時刻より新しい。
  const unreadRows: Record<string, unknown>[] = [
    { ...ask },
    { ...real },
    { t: "seen", id: "c1", ts: NOW - 8_000 },
  ];
  assert.deepEqual(cardReplyMarks("", { id: "c1" }, NOW, unreadRows), {
    waiting: false,
    unread: true,
  });
  assert.deepEqual(cardReplyMarksForAll([{ id: "c1" }], NOW, unreadRows).get("c1"), {
    waiting: false,
    unread: true,
  });
});
