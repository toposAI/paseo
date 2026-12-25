import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Linking, Pressable, Text, View, type LayoutChangeEvent } from "react-native";
import {
  getPaseoClient,
  useHosts,
  useRpc,
  type PluginButtonContentProps,
  type PluginButtonRegistration,
  type PluginPopoverProps,
  type PluginClientContext,
  type PluginScreenProps,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useToast } from "@getpaseo/plugin/client/react-native";
import { CardDirectRow } from "./client/CardDirectRow";
import { CARD_DIRECT_KIND, CARD_DIRECT_VERSION, CardDirectDataSchema } from "./shared/card-direct";
import { ChildThreadsSidebar, CHILD_THREADS_SCREEN_ID } from "./client/ChildThreadsSidebar";
import { ChildThreadsView } from "./client/ChildThreadsView";
import { ConceptNoteView } from "./client/ConceptNoteView";
import { NOTE_VIEW_SCREEN_ID } from "./shared/note-view";
import {
  SHARED_PROJECT_SCREEN_ID,
  SharedProjectView,
  useSharedUnread,
} from "./client/SharedProjects";
import { ConfirmBoxView } from "./client/ConfirmBoxView";
import {
  WINDOWB_PANEL_ID,
  WINDOWB_PANEL_TITLE,
  WindowBInstructionsPanel,
  openWindowBInstructions,
} from "./client/WindowBInstructions";
import { WindowBBand } from "./client/WindowBBand";
import {
  openPriorityPanel,
  PriorityPanel,
  PRIORITY_PANEL_ID,
  PRIORITY_PANEL_TITLE,
} from "./client/PriorityPanel";
import { WINDOW_B_AGENT_ID } from "./shared/windowb-instructions";
import { onBoxChanged } from "./client/events";
import { watchBoxSignal } from "./client/change-signal";
import { setSidebarMode, useSidebarMode } from "./client/sidebar-mode";
import { setScreenOpener } from "./client/screens";
import { SIDEBAR_SECTION_LABELS } from "./shared/sidebar-section-mode";
import { boxSignalRpc, confirmBoxCountRpc } from "./shared/contract";
import {
  FOOTER_TABS,
  BOX_TAB_SCREEN_ID,
  bugBadgeCount,
  footerTitle,
  type FooterTabId,
} from "./shared/footer-tabs";

const COUNT_MS = 30_000;
const SCREEN_ID = "main";
// 110番メール整理の Compose UI(launchd com.toposai.mailtriage_compose_ui、Tailscale IP限定バインド)。
const MAIL_UI_URL = "http://100.85.224.7:8731/";

// `contribute` が受けたもの。下部バーの項目(contribute の中で登録する関数)とヘッダボタンの登録で共用。
// 画面を開く・ボタンを足す操作は `contribute` 実行後だけ呼ばれるが、型を締めるため null チェックを置く。
let client: PluginClientContext | null = null;
// ワークスペース id → 確認箱ヘッダボタンの登録(重複させない)。
const headerButtons = new Map<string, { remove(): void }>();

function openMailUi() {
  void Linking.openURL(MAIL_UI_URL);
}

function MailLink() {
  return <SidebarRow icon="Mail" label={footerTitle("mail")} onPress={openMailUi} />;
}

/**
 * サイドバー下部のタブ(PC も iPhone も同じ並び: ユーザー判断 / バグ報告 / スレ一覧 /
 * 構想一覧 / メールUI)。2026-10-24 ユーザー指示で「ユーザー判断」を確認箱の中から
 * 下部バーへ出し、確認箱そのものは「バグ報告」から開く形にした。
 * 2026-10-26 ユーザー指示で「子スレ完了」を撤去した(完了報告は完了箱Cへ一本化)。
 * バーの項目はアイコンだけが出るので、`label` は読み上げ用(と設定画面の項目名)になる。
 */
function SidebarSectionLink({
  section,
  icon,
  trailing,
}: {
  section: "threads" | "concepts" | "projects";
  icon: string;
  trailing?: ReactElement;
}) {
  const mode = useSidebarMode();
  // 構想一覧はもう一度押すとスレ一覧へ戻る(iPhone 幅の下部バーには「スレ一覧」ボタンが無いため)。
  const press = useCallback(
    () => setSidebarMode(section === "concepts" && mode === "concepts" ? "threads" : section),
    [section, mode],
  );
  return (
    <SidebarRow
      icon={icon}
      label={SIDEBAR_SECTION_LABELS[section]}
      active={mode === section}
      onPress={press}
      trailing={trailing}
    />
  );
}

// 10px では下部バーの丸バッジ(17px)の中で数字が潰れ気味、との点検指摘(2026-11-04)があり 11px へ。
const badgeText = { color: "#ffffff", fontSize: 11, fontWeight: "700" as const };

/** 件数そのままのバッジ。0/取得前は出さない(既存の確認箱バッジと同じ)。
 * `unknown`(数え切れていない)は件数の代わりに「!」を出す(0 件と読ませない)。 */
function CountBadge({
  n,
  unknown = false,
  text,
}: {
  n: number | undefined;
  unknown?: boolean;
  /** 「1/10」のように件数の代わりに出す文字。null は出さない(undefined なら n を出す) */
  text?: string | null;
}) {
  if (unknown) return <Text style={badgeText}>!</Text>;
  if (text !== undefined) return text === null ? null : <Text style={badgeText}>{text}</Text>;
  if (!n) return null;
  return <Text style={badgeText}>{n > 99 ? "99+" : n}</Text>;
}

/**
 * 下部バーの「ユーザー判断」1行の件数。確認箱のバッジと同じ回り方(30秒毎 + 変更通知)で取り直す。
 * 「子スレ完了」のバッジは 2026-10-26 に撤去した(完了報告は完了箱Cへ一本化)。
 */
function useJudgmentBadge(): {
  n: number | undefined;
  unknown: boolean;
} {
  const count = useRpc(confirmBoxCountRpc);
  const signalTimes = useRpc(boxSignalRpc);
  const [n, setN] = useState<number | undefined>(undefined);
  const [unknown, setUnknown] = useState(false);
  useEffect(() => {
    let alive = true;
    // 一時的な失敗では前回の件数を残す(バッジが消えると「未確認が無くなった」と読めるため)。
    // 数字は確認箱の判断タブに**並ぶカードの数**(件数 RPC の `open`。サーバーも一覧と同じ
    // `judgmentBadgeRows` で数える)。窓口Aの `presentable` は内訳行にだけ出し、バッジには使わない
    // (バッジと一覧が食い違う原因だった。2026-11-21 ユーザー「バッジ1つだけど、中見ると4件」)。
    // 0 のときは `CountBadge` が何も出さない。Vault を読めないときは「!」で 0 件と区別する。
    const tick = () =>
      count({})
        .then((r) => {
          if (!alive) return null;
          setUnknown(!r.openKnown);
          setN(r.open);
          return null;
        })
        .catch(() => {});
    void tick();
    const timer = setInterval(tick, COUNT_MS);
    const off = onBoxChanged(() => void tick());
    // 子スレの完了・取り下げの合図でも取り直す(下部バーのバッジを30秒待たせない。2026-10-24)
    const stop = watchBoxSignal(
      () => signalTimes({}),
      () => void tick(),
    );
    return () => {
      alive = false;
      clearInterval(timer);
      off();
      stop();
    };
  }, [count, signalTimes]);
  return { n, unknown };
}

/**
 * 下部バーの「ユーザー判断」の1行(PC も iPhone も同じ)。
 * 件数は**確認箱の判断タブに並ぶカードの数**(件数 RPC の `open`)。内訳(窓口Aがいま出せる数など)は
 * 確認箱の中の1行に出す。0 なら出さない。
 */
function BoxTabLink({ currentScreen, openScreen }: BoxTabLinkProps) {
  const badge = useJudgmentBadge();
  // 押しても数字を取る(RPC)ことはしない。押下で件を先取りすると窓口Aの台帳を書き、窓口Aが既に
  // 抱えている件の期限を縮めてしまう(claim_next は抱えた件の期限を上書きする)。バッジの数字は
  // 1/0 なので先取りの利点も無い。画面を開くだけにし、実際に出す1件は窓口Aが選ぶ(2026-10-29 出口レビュー1巡目)。
  const press = useCallback(() => {
    openScreen({ screenId: BOX_TAB_SCREEN_ID });
  }, [openScreen]);
  const active = currentScreen?.screenId === BOX_TAB_SCREEN_ID;
  // jsx を prop に渡すと lint(react-perf)に当たるので、要素は一度だけ作る。
  // 一覧と同じ数(例 4)。内訳は確認箱の中の1行。
  const trailing = CountBadge({
    n: badge.n,
    unknown: badge.unknown,
  });
  return (
    <SidebarRow
      icon="CircleHelp"
      label={footerTitle("judgment")}
      active={active}
      onPress={press}
      trailing={trailing ?? undefined}
    />
  );
}

type BoxTabLinkProps = Pick<PluginSidebarItemProps, "currentScreen" | "openScreen">;

/** 下部バーの「バグ報告」のバッジ=未対応のバグ報告の数(通知の未読は箱の中に出す)。 */
function useBugBadge(): number | undefined {
  const count = useRpc(confirmBoxCountRpc);
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = () => {
      // ホストの接続が差し替わると RPC は**同期的に** throw しうる。効果の中で投げると、
      // 行単位のエラー境界(`sidebar-items/index.tsx` の `renderError`)がこの行だけを
      // 無言で消す(2026-11-07 本番で「バグ報告」が消えた)。同期例外も握りつぶす。
      try {
        return (
          count({})
            .then((r) => alive && setN(bugBadgeCount(r)))
            // 一時的な失敗では前回の件数を残す(`BoxTabLink` と同じ)。
            .catch(() => {})
        );
      } catch {
        return Promise.resolve();
      }
    };
    void tick();
    const timer = setInterval(tick, COUNT_MS);
    const off = onBoxChanged(() => void tick());
    return () => {
      alive = false;
      clearInterval(timer);
      off();
    };
  }, [count]);
  return n ?? undefined;
}

/**
 * 下部バーの「バグ報告」1行。確認箱そのものを開く(中は バグ報告・通知・優先順位 の3枚)。
 * ヘッダボタン(各ワークスペースの確認箱ポップオーバー)の登録もここで行う
 * (この行は どの幅でも必ず描かれるので、登録の入口として常駐する)。
 */
function Sidebar({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const n = useBugBadge();
  return <SidebarWithHeaderButton currentScreen={currentScreen} openScreen={openScreen} n={n} />;
}

/**
 * ワークスペースごとの確認箱ヘッダボタンの登録と、下部バーの「バグ報告」1行。
 * 登録簿はモジュール側に置く(項目が再マウントされても取り直さず、ワークスペースの増減だけを見る)。
 * ワークスペースを1つも持たないとき(登録先が無いとき)は何も描かない。
 */
function SidebarWithHeaderButton({
  currentScreen,
  openScreen,
  n,
}: Pick<PluginSidebarItemProps, "currentScreen" | "openScreen"> & { n: number | undefined }) {
  const hosts = useHosts();
  const toast = useToast();
  const open = useCallback(() => openScreen({ screenId: SCREEN_ID }), [openScreen]);
  const { registered, tick } = useRegisteredHeaderButtons();

  // `useHosts()` は同じ配列を返し続ける(ホスト一覧が変わった時だけ差し替わる)ので、後から増えた
  // ワークスペースを取りに行くには tick を依存に入れる必要がある(30秒毎。1ホストにつき `workspaces.list` 1回)。
  useEffect(() => {
    let alive = true;
    for (const host of hosts) {
      if (host.status !== "online") continue;
      // `getPaseoClient` は接続が差し替わった直後に**同期的に** throw する。効果の中で投げると
      // 行単位のエラー境界がこの「バグ報告」行だけを無言で消すので、取得全体を promise に包む。
      void Promise.resolve()
        .then(() => getPaseoClient(host.serverId).workspaces.list())
        .then((res) => {
          if (!alive) return null;
          for (const ws of res.entries ?? []) {
            const workspaceId = (ws as { id: string }).id;
            if (registered.has(workspaceId) || !client) continue;
            const c = client;
            registered.set(
              workspaceId,
              c.addHeaderButton({
                id: "box",
                workspaceId,
                button: {
                  title: "確認箱",
                  icon: "Inbox",
                  behavior: { kind: "popover", Content: Popover },
                },
              }),
            );
          }
          return null;
        })
        .catch(() => {});
    }
    // オンラインのホストが一覧に揃ってから窓口Bのワークスペースを探す(揃う前に探すと、後から来た
    // ホストを次の10秒の巡回まで見ない)。`hosts`・`registered` は取得のたびに変わる(=取り直し)。
    // ここも接続差し替え直後は同期的に throw しうる(効果内の例外はこの行だけを消す)。
    try {
      if (hosts.some((host) => host.status === "online")) void refreshWindowBWorkspace(hosts);
    } catch {
      /* 次の tick で取り直す */
    }
    return () => {
      alive = false;
    };
  }, [hosts, registered, tick, toast]);

  const trailing = CountBadge({ n });
  return (
    <SidebarRow
      icon="Bug"
      label={footerTitle("bugs")}
      active={currentScreen?.screenId === SCREEN_ID}
      onPress={open}
      trailing={trailing ?? undefined}
    />
  );
}

/** PC 幅の下部バー「通知」: 確認箱の通知タブを開く(2026-11-12 ユーザー指示)。 */
function NotificationsLink({ currentScreen, openScreen }: PluginSidebarItemProps) {
  const open = useCallback(
    () => openScreen({ screenId: SCREEN_ID, params: { tab: "notify" } }),
    [openScreen],
  );
  return (
    <SidebarRow
      icon="Bell"
      label={footerTitle("notifications")}
      active={currentScreen?.screenId === SCREEN_ID && currentScreen.params.tab === "notify"}
      onPress={open}
    />
  );
}

/** 窓口Bのワークスペース id(見つけたら覚える。下部バー「指示一覧」が押された時に使う)。 */
let windowBWorkspaceId: string | null = null;

/** PC 幅の下部バー「指示一覧」: 窓口Bの指示一覧パネルを開く(ヘッダボタンと同じ入口)。 */
function InstructionsLink(props: PluginSidebarItemProps) {
  // iPhone 幅ではパネルを開いてもサイドバーが上に残るので、押した時に閉じる(ホストの追加 prop)。
  const closeSidebar = (props as { closeSidebar?: () => void }).closeSidebar;
  const hosts = useHosts();
  const toast = useToast();
  const open = useCallback(() => {
    const c = client;
    if (!c) return;
    const fail = () => toast.error("指示一覧を開けませんでした(窓口Bのスレが見つかりません)");
    const go = (id: string) => {
      closeSidebar?.();
      openWindowBFor(c, id, fail);
    };
    if (windowBWorkspaceId) {
      go(windowBWorkspaceId);
      return;
    }
    void findWindowBWorkspace(hosts).then((id) => {
      if (!id) return fail();
      windowBWorkspaceId = id;
      return go(id);
    });
  }, [hosts, toast, closeSidebar]);
  return <SidebarRow icon="ListChecks" label={footerTitle("instructions")} onPress={open} />;
}

const menuRowStyle = { paddingVertical: 10, paddingHorizontal: 16 } as const;

/** 三点リーダの中身。設定はホストが渡す `openSettings`(型に無い追加 prop)で開く。 */
function MenuContent({
  theme,
  close,
  openSettings,
}: PluginPopoverProps & { openSettings?: () => void }) {
  const pressSettings = useCallback(() => {
    close();
    openSettings?.();
  }, [close, openSettings]);
  const textStyle = useMemo(
    () => ({ color: theme.colors.foreground, fontSize: 14 }),
    [theme.colors.foreground],
  );
  return (
    <View testID="topos-footer-menu">
      <Pressable
        style={menuRowStyle}
        onPress={pressSettings}
        accessibilityRole="button"
        testID="topos-footer-menu-settings"
      >
        <Text style={textStyle}>設定</Text>
      </Pressable>
    </View>
  );
}

/** 下部バー右端の三点リーダ。設定を入れたメニューを開く。 */
function FooterMenu(props: PluginSidebarItemProps) {
  const { openPopover } = props;
  const openSettings = (props as { openSettings?: () => void }).openSettings;
  const press = useCallback(() => {
    openPopover((popoverProps) => <MenuContent {...popoverProps} openSettings={openSettings} />);
  }, [openPopover, openSettings]);
  return <SidebarRow icon="Ellipsis" label={footerTitle("menu")} onPress={press} />;
}

/**
 * ヘッダボタンの登録簿。ワークスペースは後から増えるので、一定間隔で列挙し直す
 * (`tick` を効果の依存に入れて再実行させる。`registered` は Map なので、古い参照でも中身は最新)。
 */
function useRegisteredHeaderButtons(): { registered: typeof headerButtons; tick: number } {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((v) => v + 1), COUNT_MS);
    return () => clearInterval(timer);
  }, []);
  return { registered: headerButtons, tick };
}

/** 確認箱の最上部のアイコン列が画面を切り替えるための入口(`contribute` が受けた ctx 経由)。 */
function openBoxScreen(input: { screenId: string; params?: Record<string, string> }) {
  client?.openScreen(input);
}

/**
 * スレを、ホストの画面遷移の受け口(`navigation.openAgent`)で開く関数。確認箱の「スレを開く」は
 * 右カラムの配置(`placement`)を自分で選ぶので、`navigation` そのものではなくこの関数を受け取る。
 * スクリーン(全画面)と「ユーザー判断」の両方で同じものを使う。
 */
function useOpenAgent(
  navigation: PluginScreenProps["navigation"],
): ((input: { agentId: string; placement?: "right" }) => Promise<void>) | undefined {
  return useMemo(
    () =>
      navigation
        ? async (input: { agentId: string; placement?: "right" }) => {
            navigation.openAgent(input);
          }
        : undefined,
    [navigation],
  );
}

/** 確認箱の `?tab=`。不正な値はバグ報告に倒す(下部バーから開いたときの既定)。 */
function boxInitialTab(param: string | undefined): "bugs" | "notify" | "reports" | "priority" {
  return param === "notify" || param === "reports" || param === "priority" ? param : "bugs";
}

function Screen({ theme, navigation, layout, params, host }: PluginScreenProps) {
  const tab = boxInitialTab(params.tab);
  const openAgent = useOpenAgent(navigation);
  return (
    <ConfirmBoxView
      key={tab}
      theme={theme}
      hostId={host.id}
      openAgent={openAgent}
      layout={layout}
      openScreen={openBoxScreen}
      initialTab={tab}
    />
  );
}

/**
 * 下部バーの「ユーザー判断」から開く画面。そのタブだけを出す(並びは出さない)。
 * タブごとに状態(絞り込み・並び)を持ち越さないよう `key` で作り直す。
 */
function BoxTabScreen({ theme, navigation, layout, params, host }: PluginScreenProps) {
  const openAgent = useOpenAgent(navigation);
  // `tab=priority` で開かれたら優先順位のタブだけを出す。
  const tab = params.tab === "priority" ? "priority" : "items";
  return (
    <ConfirmBoxView
      key={tab}
      theme={theme}
      hostId={host.id}
      openAgent={openAgent}
      layout={layout}
      mode={tab}
      openScreen={openBoxScreen}
    />
  );
}

function ChildThreadsScreen({ theme, params }: PluginScreenProps) {
  const focusId = params.focusId ?? null;
  return <ChildThreadsView theme={theme} focusId={focusId} />;
}

function ConceptNoteScreen({ theme, params, navigation, host }: PluginScreenProps) {
  return (
    <ConceptNoteView
      theme={theme}
      path={params.path ?? null}
      openScreen={openBoxScreen}
      openAgent={navigation?.openAgent}
      serverId={host.id}
    />
  );
}

function SharedProjectScreen({ theme, params }: PluginScreenProps) {
  return (
    <SharedProjectView
      theme={theme}
      projectId={params.id ?? null}
      title={params.name ?? ""}
      openScreen={openBoxScreen}
      screenId={SHARED_PROJECT_SCREEN_ID}
    />
  );
}

// ホストのポップオーバー面は maxHeight 440 で、超えた分は中でスクロールになる。
// チャットペインは下端に入力欄を置くので、箱からはみ出させない(440 に収める)。
const popoverStyle = { height: 420 };

/**
 * ポップオーバーは最大420pxの箱に収まる(ホスト側 `PluginPopoverContent` の maxWidth)。
 * ペインの出し分けは**窓幅ではなく箱の幅**で決める必要があるので、自分の幅を測って渡す
 * (窓が広いPCでもポップオーバーは狭いため、窓幅で判定すると一覧とチャットが同じ箱に
 * 押し込まれて潰れる)。
 */
function Popover({ theme, workspaceId, close }: PluginButtonContentProps) {
  const [width, setWidth] = useState(0);
  const onLayout = useCallback(
    (e: LayoutChangeEvent) => setWidth(Math.round(e.nativeEvent.layout.width)),
    [],
  );
  // 優先順位は浮いた枠に出さず、ワークスペースのパネル(PC=右カラム・狭い画面=全画面)で開く。
  const toast = useToast();
  const openPriority = useCallback(() => {
    const c = client;
    const failed = () => toast.error("優先順位を開けませんでした");
    if (!c) {
      failed();
      return;
    }
    const opened = openPriorityPanel(
      (id, options) => c.openPanel(id, { workspaceId, location: options.location }),
      failed,
    );
    if (opened) close();
  }, [workspaceId, close, toast]);
  return (
    <View style={popoverStyle} onLayout={onLayout}>
      <ConfirmBoxView
        theme={theme}
        containerWidth={width || undefined}
        onOpenPriority={openPriority}
      />
    </View>
  );
}

// 下部バーの各項目の中身。キーは `FOOTER_TABS` の id(並び順だけを SSOT に持たせ、中身はここで結ぶ)。
const FooterJudgment = (props: PluginSidebarItemProps) => <BoxTabLink {...props} />;
const FooterThreads = () => <SidebarSectionLink section="threads" icon="ListTree" />;
const FooterConcepts = () => <SidebarSectionLink section="concepts" icon="Lightbulb" />;
// 共有プロジェクトの未読合計をバッジに出す(参加中のものだけ。設定が無いときは出さない)。
function FooterProjects() {
  const n = useSharedUnread();
  const trailing = CountBadge({ n });
  return <SidebarSectionLink section="projects" icon="Users" trailing={trailing ?? undefined} />;
}

const FOOTER_COMPONENTS: Record<FooterTabId, (props: PluginSidebarItemProps) => ReactElement> = {
  judgment: FooterJudgment,
  bugs: Sidebar,
  "sidebar-threads": FooterThreads,
  "sidebar-concepts": FooterConcepts,
  "sidebar-projects": FooterProjects,
  mail: MailLink,
  notifications: NotificationsLink,
  instructions: InstructionsLink,
  menu: FooterMenu,
};

// ---------------------------------------------------------------- ぼくの指示(窓口Bの右側)
// 2026-10-30 08:18 ユーザー(確認箱)「右側に一覧(PCは常時・iPhoneはボタンで開閉)で作る」。
// PC は窓口Bのスレを開くと右カラムに自動で出る(ホスト側 `usePluginAutoOpenPanels` が `autoOpen` を読む。
// 欄に別の物が開いていれば隠さず後ろへ足す)。iPhone 幅は出さず、「指示」ボタンで全画面に開く。
// ボタンは窓口Bのワークスペースにだけ出す(`refreshWindowBWorkspace` が見つけたら `binary` を立てる)。
const WINDOWB_HEADER_ID = "windowb-instructions";
const windowBHeaderButtons = new Map<string, PluginButtonRegistration>();

function openWindowBFor(c: PluginClientContext, workspaceId: string, onError: () => void) {
  const openPanel = c.openPanel.bind(c);
  openWindowBInstructions(
    (id, options) => openPanel(id, { workspaceId, location: options.location }),
    workspaceId,
    onError,
  );
}

function removeWindowBHeaderButton(workspaceId: string) {
  windowBHeaderButtons.get(workspaceId)?.remove();
  windowBHeaderButtons.delete(workspaceId);
}

function addWindowBHeaderButton(c: PluginClientContext, workspaceId: string) {
  if (windowBHeaderButtons.has(workspaceId)) return;
  windowBHeaderButtons.set(
    workspaceId,
    c.addHeaderButton({
      id: WINDOWB_HEADER_ID,
      workspaceId,
      button: {
        title: "指示一覧",
        icon: "ListChecks",
        // 「…」に畳まず直接表示(2026-10-30 ユーザー「窓口Bの指示一覧を直接表示、他は全部3点リーダの中」)。
        pinned: true,
        visible: false,
        behavior: {
          kind: "action",
          onPress: () => {
            // 開けなかったとき、押したのに何も起きない状態を残さない(画面側が1行出す)。
            openWindowBFor(c, workspaceId, () => undefined);
          },
        },
      },
    }),
  );
}

const WINDOW_B_LOOKUP_MS = 10_000;
let windowBLookupAt = 0;

/**
 * 窓口Bのスレのワークスペースを探す(見つかったらそのボタンを出す)。30秒ごとの巡回から呼ばれるが、
 * スレ一覧の取得は重いので、前回から `WINDOW_B_LOOKUP_MS` 経っていなければ何もしない。
 * 分からないままなら、30秒ごとに1回だけ取り直す。
 */
/** 窓口Bのスレが開いているワークスペースを探す(見つからなければ null。次の巡回で取り直す)。 */
async function findWindowBWorkspace(hosts: ReturnType<typeof useHosts>): Promise<string | null> {
  for (const host of hosts) {
    if (host.status !== "online") continue;
    const c = getPaseoClient(host.serverId);
    try {
      const res = await c.agents.list({ scope: "active", includeBackground: true });
      // 1件は `{ agent, project }` の入れ子(スレの本体は `agent`)。ID は接頭辞(8文字)でなく全体で比べる
      // (同じ接頭辞の別スレがあれば、そちらのワークスペースを掴んでしまう)。
      const isWindowB = (e: unknown): e is { agent?: { workspaceId?: string } } =>
        String((e as { agent?: { id?: string } })?.agent?.id ?? "").toLowerCase() ===
        WINDOW_B_AGENT_ID.toLowerCase();
      const entry = res.entries.find(isWindowB);
      const workspaceId = entry?.agent?.workspaceId;
      if (workspaceId) {
        return workspaceId;
      }
    } catch {
      // このホストは引けなかった。次のホスト・次の巡回で取り直す。
    }
  }
  return null;
}

/** ワークスペースを探す(見つかったらボタンを出す)。前回から `WINDOW_B_LOOKUP_MS` 内は何もしない。 */
async function refreshWindowBWorkspace(hosts: ReturnType<typeof useHosts>): Promise<void> {
  const now = Date.now();
  if (now - windowBLookupAt < WINDOW_B_LOOKUP_MS) return;
  windowBLookupAt = now;
  await showWindowBButtonsIn(hosts);
}

/**
 * 「指示」ボタンを窓口Bのワークスペースにだけ出す(iPhone 幅の入口。PC は自動で開く)。別の
 * ワークスペースに出ていたら外す。引けなかったときは何もしない(次の巡回で取り直す)。
 */
async function showWindowBButtonsIn(hosts: ReturnType<typeof useHosts>): Promise<void> {
  const found = await findWindowBWorkspace(hosts);
  if (found) windowBWorkspaceId = found;
  if (!found || !client) return;
  addWindowBHeaderButton(client, found);
  windowBHeaderButtons.get(found)?.update({ visible: true });
  for (const id of windowBHeaderButtons.keys()) {
    if (id !== found) removeWindowBHeaderButton(id);
  }
  return;
}

/** ヘッダボタンを外す。`contribute` 冒頭と片付けの両方から呼ぶ(登録簿を残したまま捨てると外せなくなる)。 */
function removeHeaderButtons() {
  for (const r of headerButtons.values()) r.remove();
  headerButtons.clear();
  for (const r of windowBHeaderButtons.values()) r.remove();
  windowBHeaderButtons.clear();
}

export default function contribute(ctx: PluginClientContext) {
  client = ctx;
  // 面板・行からも画面を開けるように、画面を開く入口を預けておく(別の面板から優先順位の画面など)。`contribute` より前に描かれることはない(プラグインの読み込み時に1度だけ呼ばれる)。
  setScreenOpener(openBoxScreen);
  // ヘッダボタンはワークスペース単位でしか登録できないため、サイドバー項目(常駐)が
  // ホストのワークスペース一覧を見て各々へ登録する(`useRegisteredHeaderButtons` が登録簿を持つ)。

  // 判断カードの行(2026-11-01 試作)。サーバー側が `judgment_window.py next` の返したカードを
  // そのままタイムライン行として貼り、ここは描くだけ。本文はモデルの返答に出さない。
  ctx.addTimelineRenderer({
    kind: CARD_DIRECT_KIND,
    version: CARD_DIRECT_VERSION,
    schema: CardDirectDataSchema,
    Component: CardDirectRow,
  });

  ctx.addScreen({ id: CHILD_THREADS_SCREEN_ID, title: "子スレ", Component: ChildThreadsScreen });
  ctx.addSidebarHeaderItem({
    id: "child-threads",
    title: "子スレ",
    Component: ChildThreadsSidebar,
  });
  ctx.addScreen({
    id: SHARED_PROJECT_SCREEN_ID,
    title: "共有プロジェクト",
    Component: SharedProjectScreen,
  });
  ctx.addScreen({ id: NOTE_VIEW_SCREEN_ID, title: "構想ノート", Component: ConceptNoteScreen });
  ctx.addScreen({ id: SCREEN_ID, title: "確認箱", Component: Screen });
  ctx.addScreen({ id: BOX_TAB_SCREEN_ID, title: "確認箱", Component: BoxTabScreen });
  // 並びは `FOOTER_TABS`(SSOT)の順で登録する。幅ごとの出し分けと PC の固定順はホスト側
  // (`sidebar-nav/footer-bar-layout.ts`)が決める。メールUIと共有プロジェクトは Topos で使うため
  // Paseo の下部バーへは登録しない(2026-12-15 ユーザー決定。中身の部品と画面は残す)。
  for (const tab of FOOTER_TABS) {
    if (tab.id === "mail" || tab.id === "sidebar-projects") continue;
    ctx.addSidebarFooterItem({
      id: tab.id,
      title: tab.title,
      Component: FOOTER_COMPONENTS[tab.id],
    });
  }
  // 窓口Bの右側の「ぼくの指示」の一覧(2026-10-30)。中身は Python 1か所が組み立てる読み取り専用の面。
  // 右カラム(`right`)と主ペイン(`workspace`)の両方に置けるようにする: PC は右、iPhone は全画面。
  // ワークスペース単位のパネルとして登録する(中身は窓口Bが開いているかに関係なく同じ一覧なので、
  // コマンドセンター・ヘッダボタンというワークスペース単位の入口から素直に開ける)。
  ctx.addWorkspacePanel({
    id: WINDOWB_PANEL_ID,
    title: WINDOWB_PANEL_TITLE,
    icon: "ListChecks",
    context: "workspace",
    locations: ["workspace", "right"],
    // 窓口Bのスレを開いたら右カラムに出す(2026-10-30 ユーザー「PCは常時」)。狭い画面では出さない。
    // 狭い画面では右端から左へスワイプすると開く(2026-10-30 ユーザー「窓口Bの場面で右端からスワイプ」)。
    autoOpen: { whenAgentIds: [WINDOW_B_AGENT_ID], edgeSwipe: true },
    // 会話の上の細い帯「指示 N件・赤1」(2026-10-30 ユーザー「Cもいいね。やって」)。押すと一覧を開く。
    band: { whenAgentIds: [WINDOW_B_AGENT_ID], Component: WindowBBand },
    Component: WindowBInstructionsPanel,
  });
  // 優先順位(2026-11-02 ユーザー「PCはチャット欄の右カラム、iPhoneは全画面」)。指示一覧と同じ右カラムに
  // タブとして入り、前へ出る(閉じると下の指示一覧がまた出る)。入口は確認箱ポップオーバーの「優先順位」タブ。
  ctx.addWorkspacePanel({
    id: PRIORITY_PANEL_ID,
    title: PRIORITY_PANEL_TITLE,
    icon: "ListOrdered",
    context: "workspace",
    locations: ["workspace", "right"],
    Component: PriorityPanel,
  });
  // ヘッダボタンの登録簿は下部バーの項目の寿命に合わせて消す(再マウント時に作り直す)。
  removeHeaderButtons();
  return () => {
    removeHeaderButtons();
    client = null;
  };
}
