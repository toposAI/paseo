import { describe, expect, it } from "vitest";
import { createAssistantMarkdownParser } from "./assistant-markdown-parser";
import { groupAssistantImageBlocks } from "./assistant-image-gallery";
import { parseAssistantImageMarkdownEntries } from "./assistant-image-metadata";
import { htmlImagesToMarkdown } from "./html-image-markdown";

const PATH = "/Users/u/repo/.git/ui-1/final/iphone_storage.png";

describe("htmlImagesToMarkdown", () => {
  it("rewrites an img tag, with or without a size", () => {
    expect(htmlImagesToMarkdown(`<img src="${PATH}">`)).toBe(`![](<${PATH}>)`);
    expect(htmlImagesToMarkdown(`<img src="${PATH}" height="800">`)).toBe(`![](<${PATH}>)`);
    expect(htmlImagesToMarkdown(`<IMG width=300 alt='画面' src='/a b.png' />`)).toBe(
      "![画面](</a b.png>)",
    );
  });

  it("leaves markdown images, code and src-less tags alone", () => {
    for (const text of [
      `![](${PATH})`,
      '`<img src="/a.png">` は出ない',
      '```html\n<img src="/a.png">\n```',
      '    <img src="/a.png">',
      '~~~\n<img src="/a.png">',
      '<img height="800">',
      '<img src="/a.png"',
      '<img\n\nsrc="/a.png">',
      '\\<img src="/a.png">',
      '<!-- <img src="/a.png"> -->',
    ]) {
      expect(htmlImagesToMarkdown(text)).toBe(text);
    }
  });

  it("rewrites outside code while keeping code", () => {
    expect(htmlImagesToMarkdown('```\n<img src="/a.png">\n```\n<img src="/b.png">')).toBe(
      '```\n<img src="/a.png">\n```\n![](</b.png>)',
    );
  });

  it("rewrites list continuation lines and unquoted self-closing tags", () => {
    expect(htmlImagesToMarkdown('- a\n\n    <img src="/x.png">')).toBe("- a\n\n    ![](</x.png>)");
    expect(htmlImagesToMarkdown("<img src=/a.png/>")).toBe("![](</a.png>)");
  });

  it("hides a half-written tag under a streaming gallery", () => {
    expect(groupAssistantImageBlocks(['![a](/a.png)\n<img src="/b'])).toMatchObject([
      { kind: "images", images: [{ source: "/a.png" }] },
    ]);
  });

  it("renders as an image token", () => {
    const html = createAssistantMarkdownParser().render(
      htmlImagesToMarkdown('<img src="/a b.png" height="8">'),
    );
    expect(html).toContain('<img src="/a%20b.png"');
  });

  it("counts raw img tags as chat images and gallery members", () => {
    const first = `<img src="${PATH}" height="800">`;
    const second = "![b](/b.png)";
    expect(parseAssistantImageMarkdownEntries(first)).toEqual([{ source: PATH, alt: undefined }]);
    expect(groupAssistantImageBlocks([first, second])).toMatchObject([
      { kind: "images", images: [{ source: PATH }, { source: "/b.png" }] },
    ]);
  });
});
