import { describe, expect, it } from "vitest";
import { patchMarkdownSection } from "../../src/domain/patch.js";

describe("patchMarkdownSection", () => {
  const sample = `# Japan Trip

## Kyoto

### Restaurants
- Menbaka Fire Ramen

## Budget
- 18,000 JPY/day
`;

  it("appends content inside an existing heading without disturbing sibling sections", () => {
    const updated = patchMarkdownSection(sample, "Restaurants", "- Nishiki Market", "append");
    expect(updated).toContain("- Menbaka Fire Ramen\n- Nishiki Market");
    expect(updated).toContain("## Budget\n- 18,000 JPY/day");
  });

  it("replaces content inside an existing heading", () => {
    const updated = patchMarkdownSection(sample, "Budget", "- 22,000 JPY/day", "replace");
    expect(updated).not.toContain("18,000");
    expect(updated).toContain("## Budget\n\n- 22,000 JPY/day");
    expect(updated).toContain("### Restaurants");
  });

  it("creates a new level-2 section when heading does not exist", () => {
    const updated = patchMarkdownSection(sample, "Hotels", "- Shinjuku Granbell", "append");
    expect(updated).toContain("## Hotels\n\n- Shinjuku Granbell");
  });
});
