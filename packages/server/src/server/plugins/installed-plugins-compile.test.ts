import path from "node:path";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compilePlugin } from "./compiler.js";

// 本番で読み込む plugins/ 配下の実物が、server/client 両方のビルドを通ること。
// 2026-11-22: client/ のファイルを server から import してビルドが落ち、使用量以外のプラグインが全部落ちた。
const pluginsRoot = path.resolve(__dirname, "../../../../../plugins");

describe("installed plugins compile", () => {
  it.each(["topos-confirm-box"])(
    "%s builds both bundles",
    async (name) => {
      const dir = path.join(pluginsRoot, name);
      const pick = (...c: string[]) =>
        c.map((f) => path.join(dir, f)).find((f) => existsSync(f)) ?? null;
      const server = pick("index.server.ts", "index.server.tsx");
      const client = pick("index.client.tsx", "index.client.ts");
      const out = await compilePlugin({ client, server });
      if (server) expect(out.serverBundle).toBeTruthy();
      if (client) expect(out.clientBundle).toBeTruthy();
    },
    60_000,
  );
});
