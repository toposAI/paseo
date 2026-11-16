/**
 * カードの画像を1枚ずつ大きく出し、横スワイプ(PCは左右の矢印ボタン・←→キー)で切り替える
 * (2026-11-08 ユーザー逐語「画像一枚ずつ並べないでって言ったよね？一枚表示して横スワイプにしてって」)。
 * 「n / m」を画像の上に出す。1枚だけのときは矢印も枚数も出さない。
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import { PanResponder, Platform, Pressable, Text, View } from "react-native";
import type { ReactNode } from "react";

/** この距離(px)以上、縦より横へ動いたらスワイプとみなす。 */
const SWIPE_MIN = 40;

const bar = { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 };
const count = { color: "#1f2937", fontSize: 13, fontWeight: "600" as const, flex: 1 };
const arrow = {
  width: 44,
  height: 36,
  alignItems: "center" as const,
  justifyContent: "center" as const,
  borderRadius: 8,
  borderWidth: 1,
  borderColor: "#4b5563",
};
const arrowOff = { ...arrow, opacity: 0.3 };
const arrowText = { color: "#374151", fontSize: 18, fontWeight: "600" as const };
const arrowTextLight = { ...arrowText, color: "#fff" };
const countMid = { ...count, textAlign: "center" as const };
const countLight = { ...countMid, color: "#fff" };
const stack = { gap: 6 };
const DISABLED_STATE = { disabled: true };

/** 範囲を超えない移動先(超えるなら現在地のまま)。 */
export function clampShot(index: number, delta: number, total: number): number {
  const to = index + delta;
  return to < 0 || to >= total ? index : to;
}

/**
 * 横スワイプと←→キーを拾って onMove(-1 | +1) を呼ぶ。
 * active が false の間(畳んだカード)はキーを拾わない。
 */
export function useShotSwipe(
  onMove: (delta: -1 | 1) => void,
  active: boolean,
  /** true の間はスワイプで切り替えない(画像を拡大していて横の動きはパンに使うとき)。 */
  blocked?: () => boolean,
) {
  const moveRef = useRef(onMove);
  moveRef.current = onMove;
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_e, g) =>
          !blockedRef.current?.() && Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
        onPanResponderRelease: (_e, g) => {
          if (blockedRef.current?.()) return;
          if (Math.abs(g.dx) < SWIPE_MIN) return;
          moveRef.current(g.dx < 0 ? 1 : -1);
        },
      }),
    [],
  );
  useEffect(() => {
    if (!active || Platform.OS !== "web" || typeof window === "undefined") return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      // 入力欄・選択欄・ボタン・スライダーの矢印キーはそれぞれの操作なので奪わない。
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        tag === "BUTTON" ||
        t?.isContentEditable
      ) {
        return;
      }
      const role = t?.getAttribute?.("role");
      if (role === "button" || role === "slider") return;
      if (blockedRef.current?.()) return;
      if (e.key === "ArrowLeft") moveRef.current(-1);
      else if (e.key === "ArrowRight") moveRef.current(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);
  return pan.panHandlers;
}

function Arrow({
  delta,
  disabled,
  light,
  onMove,
}: {
  delta: -1 | 1;
  disabled: boolean;
  light?: boolean;
  onMove: (delta: -1 | 1) => void;
}) {
  const press = useCallback(() => onMove(delta), [onMove, delta]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={delta < 0 ? "前の画像" : "次の画像"}
      disabled={disabled}
      accessibilityState={disabled ? DISABLED_STATE : undefined}
      style={disabled ? arrowOff : arrow}
      onPress={press}
    >
      <Text style={light ? arrowTextLight : arrowText}>{delta < 0 ? "‹" : "›"}</Text>
    </Pressable>
  );
}

export function ShotNav({
  index,
  total,
  onMove,
  light,
}: {
  index: number;
  total: number;
  onMove: (delta: -1 | 1) => void;
  /** 暗い地(画像ビューア)の上に出すときの文字色。 */
  light?: boolean;
}) {
  if (total < 2) return null;
  return (
    <View style={bar}>
      <Arrow delta={-1} disabled={index <= 0} light={light} onMove={onMove} />
      <Text
        style={light ? countLight : countMid}
        testID="shot-count"
        accessibilityLiveRegion="polite"
      >
        画像 {index + 1} / {total}
      </Text>
      <Arrow delta={1} disabled={index >= total - 1} light={light} onMove={onMove} />
    </View>
  );
}

/** 現在の1枚(children)を、枚数表示・矢印・スワイプ付きで包む。 */
export function ShotCarousel({
  index,
  total,
  onMove,
  active,
  children,
}: {
  index: number;
  total: number;
  onMove: (delta: -1 | 1) => void;
  active: boolean;
  children: ReactNode;
}) {
  const handlers = useShotSwipe(onMove, active && total > 1);
  return (
    <View style={stack}>
      <ShotNav index={index} total={total} onMove={onMove} />
      <View {...handlers}>{children}</View>
    </View>
  );
}
