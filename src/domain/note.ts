import path from "node:path";

export const NOTE_STATUSES = ["active", "draft", "completed", "archived"] as const;
export type NoteStatus = (typeof NOTE_STATUSES)[number];

export interface NoteMetadata {
  title: string;
  domain: string;
  tags: string[];
  status: NoteStatus;
  updated_at: string;
  [key: string]: unknown;
}

export interface ParsedNote {
  path: string;
  metadata: NoteMetadata;
  body: string;
  raw: string;
  wikilinks: string[];
  contentHash: string;
}

export interface NoteChunkDraft {
  chunkIndex: number;
  headingPath: string;
  content: string;
  contextualText: string;
  tokenEstimate: number;
}

export class InvalidNotePathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidNotePathError";
  }
}

export function normalizeNotePath(
  input: string,
  options: { allowArchive?: boolean } = {},
): string {
  const trimmed = input.trim().replaceAll("\\", "/");
  if (!trimmed) {
    throw new InvalidNotePathError("Note path cannot be empty.");
  }

  if (trimmed.startsWith("/") || /^[a-zA-Z]:\//.test(trimmed)) {
    throw new InvalidNotePathError(`Absolute paths are not allowed: "${input}".`);
  }

  const normalized = path.posix.normalize(trimmed);

  if (
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.includes("/../")
  ) {
    throw new InvalidNotePathError(`Path traversal is not allowed: "${input}".`);
  }

  const segments = normalized.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      throw new InvalidNotePathError(`Invalid path segment in "${input}".`);
    }
    if (segment.startsWith(".")) {
      throw new InvalidNotePathError(
        `Hidden files or folders (including .history) are not allowed: "${input}".`,
      );
    }
  }

  if (!options.allowArchive && segments[0] === "archive") {
    throw new InvalidNotePathError(
      `Direct writes under archive/ are disallowed; use archive_note instead: "${input}".`,
    );
  }

  const withExt = normalized.endsWith(".md") ? normalized : `${normalized}.md`;
  return withExt;
}

export function inferDomainFromPath(relativePath: string): string {
  const normalized = relativePath.replaceAll("\\", "/");
  const segments = normalized.split("/");
  if (segments.length <= 1) {
    return "inbox";
  }
  const top = segments[0];
  if (top === "personal" && segments.length >= 3 && segments[1]) {
    return `personal/${segments[1]}`;
  }
  return top ?? "inbox";
}

export function inferTitleFromPath(relativePath: string): string {
  const basename = path.posix.basename(relativePath, ".md");
  return basename
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}
