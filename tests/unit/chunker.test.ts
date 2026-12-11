import { describe, expect, it } from "vitest";
import { chunkMarkdownNote } from "../../src/domain/chunker.js";
import { parseNoteMarkdown } from "../../src/domain/frontmatter.js";

describe("markdown-aware chunker", () => {
  it("tracks nested heading breadcrumbs and prepends contextual header", () => {
    const raw = `---
title: Japan Trip
domain: personal/travel
tags: [japan, food]
status: active
updated_at: 2026-12-01T00:00:00Z
---

# Japan Trip

## Kyoto

### Restaurants
- Menbaka Fire Ramen
- Nishiki Market

\`\`\`bash
# not a markdown heading
echo "hello"
\`\`\`

## Budget
Target 18,000 JPY per day.
`;
    const note = parseNoteMarkdown("personal/travel/japan.md", raw);
    const chunks = chunkMarkdownNote(note, { maxChunkChars: 1000, overlapChars: 100 });

    const restaurantChunk = chunks.find((c) => c.content.includes("Menbaka Fire Ramen"));
    expect(restaurantChunk).toBeDefined();
    expect(restaurantChunk?.headingPath).toBe("Japan Trip > Kyoto > Restaurants");
    expect(restaurantChunk?.contextualText).toContain("Title: Japan Trip");
    expect(restaurantChunk?.contextualText).toContain("Domain: personal/travel | Tags: japan, food");
    expect(restaurantChunk?.contextualText).toContain("Section: Japan Trip > Kyoto > Restaurants");
    // Code comment `# not a markdown heading` must stay inside the same chunk, not start a heading
    expect(restaurantChunk?.content).toContain("# not a markdown heading");

    const budgetChunk = chunks.find((c) => c.content.includes("18,000 JPY"));
    expect(budgetChunk?.headingPath).toBe("Japan Trip > Budget");
  });

  it("sub-splits oversized sections with overlap", () => {
    const paragraph = "PostgreSQL pgvector enables hybrid lexical and vector retrieval. ".repeat(15);
    const raw = `# Big Section\n\n${paragraph}\n\n${paragraph}\n\n${paragraph}\n`;
    const note = parseNoteMarkdown("tech/big.md", raw);
    const chunks = chunkMarkdownNote(note, { maxChunkChars: 600, overlapChars: 100 });

    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every((c, idx) => c.chunkIndex === idx)).toBe(true);
    expect(chunks.every((c) => c.headingPath === "Big Section")).toBe(true);
  });
});
