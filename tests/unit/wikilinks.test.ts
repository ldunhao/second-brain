import { describe, expect, it } from "vitest";
import { extractWikilinks } from "../../src/domain/wikilinks.js";

describe("wikilinks extraction", () => {
  it("extracts unique targets with aliases and headings while ignoring code", () => {
    const md = `
See [[rag-hybrid-search]], [[japan-tokyo-kyoto#Restaurants|Kyoto Food]], and [[rag-hybrid-search]].

Inline code \`[[not-a-link]]\` should be ignored.

\`\`\`markdown
[[also-ignored-in-fence]]
\`\`\`
`;
    expect(extractWikilinks(md)).toEqual(["rag-hybrid-search", "japan-tokyo-kyoto"]);
  });
});
