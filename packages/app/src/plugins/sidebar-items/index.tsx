import type {
  PluginHostProps,
  PluginOpenScreenInput,
  PluginPopoverProps,
  PluginScreenLocation,
  PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { usePluginHostNavigation } from "../host-navigation";
import type { PluginTheme } from "@getpaseo/plugin";
import { router, useGlobalSearchParams, usePathname } from "expo-router";
import { useCallback, useMemo, useState, type ComponentType, type RefObject } from "react";
import { type View } from "react-native";
import { withUnistyles } from "react-native-unistyles";
import {
  SidebarPopoverRoot,
  SidebarPopoverSurface,
  useSidebarPopoverAnchor,
} from "@/components/sidebar/sidebar-popover";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useToast } from "@/contexts/toast-context";
import { useHostRuntimeClient, useHosts } from "@/runtime/host-runtime";
import type { Theme } from "@/styles/theme";
import { createPluginClientStateSource } from "../client-state/source";
import { pluginScreensHostKey, rememberPluginContributionHost } from "../contribution-host";
import {
  PluginEnvironmentProvider,
  PluginPopoverContent,
  type PluginEnvironment,
} from "../popover";
import {
  buildPluginSurfaceRoute,
  currentWebPathname,
  hostIdFromPathname,
  openPluginSurfaceRoute,
} from "../routes";
import {
  selectPluginSidebarTarget,
  type PluginSidebarGroup,
  type PluginSidebarTarget,
} from "../sidebar-groups";
import { currentPluginScreen, parsePluginOpenScreenInput } from "../surface-contribution";
import { SurfaceErrorBoundary } from "../surface-error-boundary";
import { toPluginTheme } from "../theme";
import type { PluginSidebarSection } from "../types";
import { SidebarItemFrameContext, type SidebarItemFrame } from "./frame";
import { LegacyPluginSidebarRow } from "./legacy";
import { resolvePluginPlatform } from "../platform";

export { SidebarRow, SidebarSeparator } from "./kit";

type PopoverContent = ComponentType<PluginPopoverProps>;

const pluginThemeMapping = (theme: Theme) => ({ theme: toPluginTheme(theme) });

type PluginItemGroup = Extract<PluginSidebarGroup, { kind: "item" }>;

function renderNothing() {
  return null;
}

interface PluginSidebarItemEntryProps {
  group: PluginSidebarGroup;
  section: PluginSidebarSection;
  /** Render in the footer's bottom icon bar instead of as a row. */
  bar?: boolean;
  /** Anchors a popover opened by an item that renders no kit component. */
  fallbackAnchorRef: RefObject<View | null>;
  onBeforeNavigate?: () => void;
  /** Opens the app Settings screen. Not in the published props type; items read it structurally. */
  openSettings?: () => void;
  /** Closes the compact sidebar drawer. Same structural extra as `openSettings`. */
  closeSidebar?: () => void;
}

type PluginSidebarItemHostProps = Omit<PluginSidebarItemEntryProps, "group"> & {
  group: PluginItemGroup;
};

/**
 * One plugin sidebar item. Renders the item's `Component` from the host `selectPluginSidebarTarget` picks,
 * inside the plugin's runtime and its own error boundary: a throwing item renders nothing. A legacy
 * `addSidebarItem` group renders the app's own row.
 */
export function PluginSidebarItem({ group, ...props }: PluginSidebarItemEntryProps) {
  if (group.kind === "legacy") {
    return <LegacyPluginSidebarRow group={group} onBeforeNavigate={props.onBeforeNavigate} />;
  }
  return <ThemedPluginSidebarItem {...props} group={group} uniProps={pluginThemeMapping} />;
}

function PluginSidebarItemHost({
  group,
  section,
  bar,
  fallbackAnchorRef,
  onBeforeNavigate,
  openSettings,
  closeSidebar,
  theme,
}: PluginSidebarItemHostProps & { theme: PluginTheme }) {
  const pathname = usePathname();
  const routeParams = useGlobalSearchParams();
  const { plugin, item } = selectPluginSidebarTarget(group, hostIdFromPathname(pathname));
  const client = useHostRuntimeClient(plugin.serverId);
  const toast = useToast();
  // The content outlives `open` so the surface can play its exit and native sheet teardown.
  const [popover, setPopover] = useState<PopoverContent | null>(null);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const environment = useMemo<PluginEnvironment | null>(
    () =>
      client
        ? {
            installation: plugin,
            toast,
            state: createPluginClientStateSource(plugin.serverId),
          }
        : null,
    [client, plugin, toast],
  );
  const showPopover = useCallback((content: PopoverContent | null) => {
    // A function passed to a state setter is an updater, so wrap the component.
    if (content) setPopover(() => content);
    setPopoverOpen(content !== null);
  }, []);
  const handleOpenChange = useCallback((open: boolean) => {
    if (!open) setPopoverOpen(false);
  }, []);
  if (!environment) return null;
  return (
    <SurfaceErrorBoundary
      installation={plugin}
      Surface={item.Component}
      renderError={renderNothing}
    >
      <PluginEnvironmentProvider environment={environment}>
        <SidebarPopoverRoot open={popoverOpen} onOpenChange={handleOpenChange}>
          <SidebarItemContent
            plugin={plugin}
            item={item}
            section={section}
            bar={bar}
            theme={theme}
            currentScreen={currentPluginScreen(plugin, pathname, routeParams)}
            environment={environment}
            popover={popover}
            showPopover={showPopover}
            fallbackAnchorRef={fallbackAnchorRef}
            onBeforeNavigate={onBeforeNavigate}
            openSettings={openSettings}
            closeSidebar={closeSidebar}
          />
        </SidebarPopoverRoot>
      </PluginEnvironmentProvider>
    </SurfaceErrorBoundary>
  );
}

const ThemedPluginSidebarItem = withUnistyles(PluginSidebarItemHost);

function SidebarItemContent({
  plugin,
  item,
  section,
  bar,
  theme,
  currentScreen,
  environment,
  popover,
  showPopover,
  fallbackAnchorRef,
  onBeforeNavigate,
  openSettings,
  closeSidebar,
}: {
  plugin: PluginSidebarTarget["plugin"];
  item: PluginSidebarTarget["item"];
  section: PluginSidebarSection;
  bar?: boolean;
  theme: PluginTheme;
  currentScreen: PluginScreenLocation | null;
  environment: PluginEnvironment;
  popover: PopoverContent | null;
  showPopover: (content: PopoverContent | null) => void;
  fallbackAnchorRef: RefObject<View | null>;
  onBeforeNavigate?: () => void;
  openSettings?: () => void;
  closeSidebar?: () => void;
}) {
  const { anchorTo, offerAnchor, releaseAnchor, anchorToFallback } =
    useSidebarPopoverAnchor("PluginSidebarItem");
  const hosts = useHosts();
  const compact = useIsCompactFormFactor();
  const hostLabel =
    hosts.find((host) => host.serverId === plugin.serverId)?.label ?? plugin.serverId;

  const hostProps = useMemo<PluginHostProps>(
    () => ({
      theme,
      host: { id: plugin.serverId, label: hostLabel },
      layout: { compact, platform: resolvePluginPlatform() },
    }),
    [compact, hostLabel, plugin.serverId, theme],
  );
  const navigation = usePluginHostNavigation(plugin.serverId);
  const openScreen = useCallback(
    (input: PluginOpenScreenInput) => {
      const { screenId, params } = parsePluginOpenScreenInput(plugin, input);
      rememberPluginContributionHost(pluginScreensHostKey(plugin.id), plugin.serverId);
      showPopover(null);
      onBeforeNavigate?.();
      // 面から面は dismissTo で置き換え(積み重ねない)、ほかの画面からは push(戻る操作を壊さない)。
      openPluginSurfaceRoute(
        router,
        buildPluginSurfaceRoute(
          plugin.serverId,
          plugin.id,
          { kind: "surface", id: screenId },
          params,
        ),
        currentWebPathname(),
      );
    },
    [onBeforeNavigate, plugin, showPopover],
  );
  const openPopover = useCallback(
    (Content: PopoverContent) => {
      anchorToFallback(fallbackAnchorRef);
      showPopover(Content);
    },
    [anchorToFallback, fallbackAnchorRef, showPopover],
  );
  const close = useCallback(() => showPopover(null), [showPopover]);
  const frame = useMemo<SidebarItemFrame>(
    () => ({
      section,
      bar,
      title: item.title,
      testID:
        section === "header"
          ? `plugin-sidebar-${plugin.id}-${item.id}`
          : `plugin-sidebar-${section}-${plugin.id}-${item.id}`,
      anchorTo,
      offerAnchor,
      releaseAnchor,
    }),
    [anchorTo, bar, item.id, item.title, offerAnchor, plugin.id, releaseAnchor, section],
  );
  const itemProps = useMemo<PluginSidebarItemProps>(
    // `navigation` is not in the published props type (changing it would force a daemon
    // rebuild); sidebar items that open an agent read it off the props structurally.
    () =>
      ({
        ...hostProps,
        currentScreen,
        openScreen,
        openPopover,
        navigation,
        openSettings,
        closeSidebar,
      }) as PluginSidebarItemProps,
    [currentScreen, hostProps, navigation, openPopover, openScreen, openSettings, closeSidebar],
  );
  const Item = item.Component;
  const Popover = popover;
  return (
    <SidebarItemFrameContext.Provider value={frame}>
      <Item {...itemProps} />
      {Popover ? (
        <SidebarPopoverSurface
          section={section}
          title={item.title}
          testID={`${frame.testID}-popover`}
        >
          <SurfaceErrorBoundary installation={plugin} Surface={Popover}>
            <PluginEnvironmentProvider environment={environment}>
              <PluginPopoverContent>
                <Popover {...hostProps} close={close} openScreen={openScreen} />
              </PluginPopoverContent>
            </PluginEnvironmentProvider>
          </SurfaceErrorBoundary>
        </SidebarPopoverSurface>
      ) : null}
    </SidebarItemFrameContext.Provider>
  );
}
