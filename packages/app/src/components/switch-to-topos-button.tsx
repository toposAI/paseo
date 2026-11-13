import { Pressable, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  canSwitchToTopos,
  getDictation139Bridge,
  switchDictation139App,
} from "@/utils/dictation139-bridge";

// 139番アプリ内(JS橋あり)とPCブラウザに「T」を出し、家族版Toposへ切り替える
// (アプリ内は画面切替、PCブラウザは別ウインドウ)。
// 置き場所はサイドバーの「新しいワークスペース」行の右端(`SidebarNewWorkspaceRow`)。
export function SwitchToToposButton() {
  if (!canSwitchToTopos()) return null;
  // iPhoneアプリ内(JS橋あり)は従来のまま。PCブラウザだけ薄い枠と淡い色で既存ボタンに揃える。
  const isPcBrowser = getDictation139Bridge() === null;
  return (
    <Pressable
      style={[styles.switchAppButton, isPcBrowser && styles.switchAppButtonPc]}
      onPress={switchDictation139App}
      testID="sidebar-switch-to-topos"
      accessible
      accessibilityRole="button"
      accessibilityLabel="Toposへ切り替え"
      hitSlop={8}
    >
      <Text style={[styles.switchAppText, isPcBrowser && styles.switchAppTextPc]}>T</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  switchAppButton: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surfaceSidebar,
  },
  // 行の高さ(28)に収めて、上下の行との間隔を詰めない。
  switchAppButtonPc: {
    width: 28,
    height: 28,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  // ToposのPと同じ濃い色・太字。
  switchAppText: {
    color: theme.colors.foreground,
    fontWeight: "700",
    fontSize: 18,
  },
  // PCは隣の既存アイコン(灰色・細め)に合わせる。
  switchAppTextPc: {
    color: theme.colors.foregroundMuted,
    fontWeight: "500",
    fontSize: 16,
  },
}));
