import { describe, expect, it } from "vitest";
import { arrangeBarItems } from "./footer-bar-layout";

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
  it("PC: 固定の並びで6項目だけ出す(保存設定の表示・並びに左右されない)", () => {
    expect(idsOf(arrangeBarItems(make(), false))).toEqual([
      "sidebar-threads",
      "judgment",
      "notifications",
      "instructions",
      "bugs",
      "menu",
    ]);
    expect(idsOf(arrangeBarItems(make(false).toReversed(), false))).toHaveLength(6);
  });

  it("iPhone幅: 残す4項目だけ・保存設定の表示に従う(PC版の項目とメール/共有は出さない)", () => {
    expect(idsOf(arrangeBarItems(make(), true))).toEqual([
      "judgment",
      "bugs",
      "sidebar-threads",
      "sidebar-concepts",
    ]);
    expect(arrangeBarItems(make(false), true)).toEqual([]);
  });
});
