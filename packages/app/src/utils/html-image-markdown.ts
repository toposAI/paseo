import MarkdownIt from "markdown-it";

/**
 * Chat markdown is parsed with `html: false`, so `<img src="…">` would show as raw text.
 * Rewrite it to `![alt](<src>)` so both ways of attaching an image render the same.
 * Width and height are dropped on purpose: every chat image uses the same frame.
 * Code (fences, indented blocks, backtick spans) is left as written.
 */

const ATTRIBUTE = String.raw`\s+[^\s"'=<>\x60/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?`;
// A backtick span (never across a blank line) is matched first so a tag inside it is skipped.
const CODE_SPAN_OR_IMG = new RegExp(
  String.raw`(?<!\x60)(\x60+)(?!\x60)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!\x60)\1(?!\x60)` +
    String.raw`|<img((?:${ATTRIBUTE})+)\s*/?>`,
  "gi",
);
const NAMED_VALUE = /([^\s"'=<>`/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
const HAS_IMG = /<img\s/i;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };

const blockParser = new MarkdownIt({ html: false });
blockParser.core.ruler.disable("inline");

function readAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  for (const match of raw.matchAll(NAMED_VALUE)) {
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attributes[match[1]!.toLowerCase()] = value.replace(
      /&(amp|lt|gt|quot|#39);/g,
      (_, name: string) => ENTITIES[name]!,
    );
  }
  return attributes;
}

function toMarkdownImage(tag: string, rawAttributes: string): string {
  const { src, alt } = readAttributes(rawAttributes);
  const source = src?.trim();
  if (!source || source.includes("\n")) return tag;
  const label = (alt ?? "").replace(/[[\]\n]/g, " ").trim();
  return `![${label}](<${source.replace(/</g, "%3C").replace(/>/g, "%3E")}>)`;
}

function rewriteText(text: string): string {
  return text.replace(CODE_SPAN_OR_IMG, (match, ticks, rawAttributes: string | undefined) =>
    rawAttributes === undefined ? match : toMarkdownImage(match, rawAttributes),
  );
}

export function htmlImagesToMarkdown(markdown: string): string {
  if (!HAS_IMG.test(markdown)) return markdown;
  const lines = markdown.split("\n");
  const codeRanges = blockParser
    .parse(markdown, {})
    .filter((token) => (token.type === "fence" || token.type === "code_block") && token.map)
    .map((token) => token.map!);
  const parts: string[] = [];
  let next = 0;
  for (const [start, end] of codeRanges) {
    if (start > next) parts.push(rewriteText(lines.slice(next, start).join("\n")));
    parts.push(lines.slice(start, end).join("\n"));
    next = end;
  }
  if (next < lines.length) parts.push(rewriteText(lines.slice(next).join("\n")));
  return parts.join("\n");
}
