import { describe, expect, it, vi } from "vitest";
import { currentPathIsPluginSurface, openPluginSurfaceRoute } from "./routes";

const SURFACE = "/h/srv/plugin/topos-confirm-box/surface/main";

describe("openPluginSurfaceRoute", () => {
  it("面から面は dismissTo(積み重ねない)", () => {
    const nav = { push: vi.fn(), dismissTo: vi.fn() };
    openPluginSurfaceRoute(nav, `${SURFACE}?param.tab=notes`, SURFACE);
    expect(nav.dismissTo).toHaveBeenCalledTimes(1);
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("ワークスペースなど別の画面からは push(戻る操作を壊さない)", () => {
    const nav = { push: vi.fn(), dismissTo: vi.fn() };
    openPluginSurfaceRoute(nav, SURFACE, "/h/srv/workspace/abc");
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.dismissTo).not.toHaveBeenCalled();
  });

  it("パスが分からないとき(native 等)は push", () => {
    const nav = { push: vi.fn(), dismissTo: vi.fn() };
    openPluginSurfaceRoute(nav, SURFACE, null);
    expect(nav.push).toHaveBeenCalledTimes(1);
  });

  it("面のパスの判定", () => {
    expect(currentPathIsPluginSurface(SURFACE)).toBe(true);
    expect(currentPathIsPluginSurface("/h/srv/plugin/p/screen/x")).toBe(false);
    expect(currentPathIsPluginSurface("/h/srv/workspace/a")).toBe(false);
  });
});
