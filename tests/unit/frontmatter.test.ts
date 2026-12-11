import { describe, expect, it } from "vitest";
import { parseNoteMarkdown, serializeNoteMarkdown } from "../../src/domain/frontmatter.js";

describe("frontmatter parsing and serialization", () => {
  it("parses YAML frontmatter, normalizes tags, and extracts wikilinks", () => {
    const raw = `---
title: Japan Trip
domain: personal/travel
tags: [Japan, Food, japan]
status: active
updated_at: 2026-12-01T10:00:00Z
---

# Ignored For Title

Visit [[kyoto-temples|Kyoto]] and [[tokyo-food]].
`;
    const parsed = parseNoteMarkdown("personal/travel/japan.md", raw);
    expect(parsed.metadata.title).toBe("Japan Trip");
    expect(parsed.metadata.domain).toBe("personal/travel");
    expect(parsed.metadata.tags).toEqual(["japan", "food"]);
    expect(parsed.metadata.status).toBe("active");
    expect(parsed.wikilinks).toEqual(["kyoto-temples", "tokyo-food"]);
    expect(parsed.contentHash).toHaveLength(64);
  });

  it("infers defaults when plain Markdown has no frontmatter", () => {
    const raw = "# My Custom Heading\n\nJust plain notes.\n";
    const parsed = parseNoteMarkdown("personal/wishlist/new-keyboard.md", raw, {
      fallbackUpdatedAt: "2026-12-06T00:00:00.000Z",
    });

    expect(parsed.metadata.title).toBe("My Custom Heading");
    expect(parsed.metadata.domain).toBe("personal/wishlist");
    expect(parsed.metadata.tags).toEqual([]);
    expect(parsed.metadata.status).toBe("active");
    expect(parsed.metadata.updated_at).toBe("2026-12-06T00:00:00.000Z");
  });

  it("round-trips frontmatter serialization cleanly", () => {
    const serialized = serializeNoteMarkdown(
      {
        title: "Desk Setup",
        domain: "personal/wishlist",
        tags: ["desk", "hardware"],
        status: "draft",
        updated_at: "2026-12-06T12:00:00.000Z",
      },
      "## Monitors\n\n- Dell U2725QE\n",
    );
    const reparsed = parseNoteMarkdown("personal/wishlist/desk.md", serialized);
    expect(reparsed.metadata.title).toBe("Desk Setup");
    expect(reparsed.metadata.tags).toEqual(["desk", "hardware"]);
    expect(reparsed.metadata.status).toBe("draft");
    expect(reparsed.body).toContain("Dell U2725QE");
  });
});
