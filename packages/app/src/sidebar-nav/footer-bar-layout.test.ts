import { describe, expect, it } from "vitest";
import { arrangeBarItems, barHasMenu } from "./footer-bar-layout";

const ids = [
  "judgment",
  "bugs",
  "sidebar-threads",
  "sidebar-concepts",
  "sidebar-projects",
  "mail",
  "notifications",
  "instructions",
  "menu",
];
const make = (visible = true) =>
  ids.map((id) => ({ kind: "plugin", visible, group: { contributionId: id } }));
const idsOf = (list: { group?: { contributionId?: string } }[]) =>
  list.map((i) => i.group?.contributionId);

describe("arrangeBarItems", () => {
  it("PC: 固定の並びで7項目・構想一覧も下に並び三点リーダが右端", () => {
    expect(idsOf(arrangeBarItems(make(), false))).toEqual([
      "sidebar-threads",
      "judgment",
      "notifications",
      "instructions",
      "bugs",
      "sidebar-concepts",
      "menu",
    ]);
    expect(idsOf(arrangeBarItems(make(false).toReversed(), false))).toHaveLength(7);
  });

  it("iPhone幅: 6個まで・スレ一覧なし・三点リーダが右端(非表示設定でも三点リーダは残す)", () => {
    expect(idsOf(arrangeBarItems(make(), true))).toEqual([
      "judgment",
      "bugs",
      "sidebar-concepts",
      "notifications",
      "instructions",
      "menu",
    ]);
    expect(idsOf(arrangeBarItems(make(false), true))).toEqual(["menu"]);
  });

  it("三点リーダがあるときだけ歯車を出さない", () => {
    expect(barHasMenu(make())).toBe(true);
    expect(barHasMenu([])).toBe(false);
  });
});
