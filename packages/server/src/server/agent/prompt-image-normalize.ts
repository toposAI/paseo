import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const NATIVE_IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

const EXTENSION_BY_MIME_TYPE: Record<string, string> = {
  "image/heic": "heic",
  "image/heif": "heif",
  "image/heic-sequence": "heic",
  "image/heif-sequence": "heif",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
  "image/avif": "avif",
};

export type NormalizedImage =
  | { ok: true; data: string; mimeType: string }
  | { ok: false; mimeType: string; reason: string };

// Models only accept jpeg/png/gif/webp. Anything else (HEIC from a Mac browser, etc.) is converted
// to JPEG with macOS `sips`; when that is impossible the caller must tell the user, not drop it.
export function normalizeImageForModel(image: { data: string; mimeType: string }): NormalizedImage {
  const mimeType = image.mimeType.trim().toLowerCase();
  if (NATIVE_IMAGE_MIME_TYPES.has(mimeType)) {
    return { ok: true, data: image.data, mimeType };
  }
  const extension = EXTENSION_BY_MIME_TYPE[mimeType];
  if (!extension) {
    return { ok: false, mimeType, reason: "未対応の画像形式です" };
  }
  if (process.platform !== "darwin") {
    return { ok: false, mimeType, reason: "この環境ではJPEGへ変換できません" };
  }
  const dir = mkdtempSync(path.join(tmpdir(), "paseo-img-"));
  try {
    const input = path.join(dir, `in.${extension}`);
    const output = path.join(dir, "out.jpg");
    writeFileSync(input, Buffer.from(image.data, "base64"));
    execFileSync("/usr/bin/sips", ["-s", "format", "jpeg", input, "--out", output], {
      stdio: "ignore",
      timeout: 30_000,
    });
    return { ok: true, data: readFileSync(output).toString("base64"), mimeType: "image/jpeg" };
  } catch (error) {
    return {
      ok: false,
      mimeType,
      reason: `JPEGへの変換に失敗しました (${error instanceof Error ? error.message : String(error)})`,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
