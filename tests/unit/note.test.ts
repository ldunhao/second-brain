import { describe, expect, it } from "vitest";
import {
  inferDomainFromPath,
  inferTitleFromPath,
  InvalidNotePathError,
  normalizeNotePath,
} from "../../src/domain/note.js";

describe("note path validation and domain inference", () => {
  it("normalizes relative paths and ensures .md suffix", () => {
    expect(normalizeNotePath("personal/travel/japan")).toBe("personal/travel/japan.md");
    expect(normalizeNotePath("tech\\rag-notes.md")).toBe("tech/rag-notes.md");
  });

  it("rejects traversal, absolute paths, hidden paths, and direct archive writes", () => {
    expect(() => normalizeNotePath("")).toThrow(InvalidNotePathError);
    expect(() => normalizeNotePath("/etc/passwd")).toThrow(InvalidNotePathError);
    expect(() => normalizeNotePath("../secret.md")).toThrow(InvalidNotePathError);
    expect(() => normalizeNotePath("tech/../../secret.md")).toThrow(InvalidNotePathError);
    expect(() => normalizeNotePath(".history/old.md")).toThrow(InvalidNotePathError);
    expect(() => normalizeNotePath("tech/.hidden.md")).toThrow(InvalidNotePathError);
    expect(() => normalizeNotePath("archive/old.md")).toThrow(InvalidNotePathError);
    expect(normalizeNotePath("archive/old.md", { allowArchive: true })).toBe("archive/old.md");
  });

  it("infers domains cleanly from folder hierarchy", () => {
    expect(inferDomainFromPath("personal/travel/japan.md")).toBe("personal/travel");
    expect(inferDomainFromPath("personal/wishlist/desk.md")).toBe("personal/wishlist");
    expect(inferDomainFromPath("tech/rag.md")).toBe("tech");
    expect(inferDomainFromPath("quick-note.md")).toBe("inbox");
  });

  it("infers readable titles from filenames", () => {
    expect(inferTitleFromPath("personal/travel/japan-tokyo_kyoto.md")).toBe("Japan Tokyo Kyoto");
  });
});
