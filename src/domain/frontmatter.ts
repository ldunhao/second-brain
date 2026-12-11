import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { sha256 } from "./hash.js";
import {
  inferDomainFromPath,
  inferTitleFromPath,
  NOTE_STATUSES,
  type NoteMetadata,
  type NoteStatus,
  type ParsedNote,
} from "./note.js";
import { extractWikilinks } from "./wikilinks.js";

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

function extractFirstHeading(body: string): string | null {
  const lines = body.split(/\r?\n/);
  let inCodeFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    const match = /^#\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return null;
}

function normalizeTags(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return Array.from(
      new Set(
        raw
          .map((item) => String(item).trim().toLowerCase())
          .filter((tag) => tag.length > 0),
      ),
    );
  }
  if (typeof raw === "string") {
    return Array.from(
      new Set(
        raw
          .split(",")
          .map((item) => item.trim().toLowerCase())
          .filter((tag) => tag.length > 0),
      ),
    );
  }
  return [];
}

function normalizeStatus(raw: unknown): NoteStatus {
  if (typeof raw === "string") {
    const lowered = raw.trim().toLowerCase();
    if ((NOTE_STATUSES as readonly string[]).includes(lowered)) {
      return lowered as NoteStatus;
    }
  }
  return "active";
}

function normalizeUpdatedAt(raw: unknown): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString();
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }
  return new Date().toISOString();
}

export function parseNoteMarkdown(
  relativePath: string,
  raw: string,
  options: { fallbackUpdatedAt?: string } = {},
): ParsedNote {
  let frontmatterRaw: Record<string, unknown> = {};
  let body = raw;

  const match = FRONTMATTER_REGEX.exec(raw);
  if (match) {
    const yamlBlock = match[1] ?? "";
    body = raw.slice(match[0].length);
    try {
      const parsed = parseYaml(yamlBlock);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        frontmatterRaw = parsed as Record<string, unknown>;
      }
    } catch {
      frontmatterRaw = {};
    }
  }

  const titleFromYaml =
    typeof frontmatterRaw.title === "string" && frontmatterRaw.title.trim().length > 0
      ? frontmatterRaw.title.trim()
      : null;

  const title =
    titleFromYaml ?? extractFirstHeading(body) ?? inferTitleFromPath(relativePath);

  const domain =
    typeof frontmatterRaw.domain === "string" && frontmatterRaw.domain.trim().length > 0
      ? frontmatterRaw.domain.trim()
      : inferDomainFromPath(relativePath);

  const tags = normalizeTags(frontmatterRaw.tags);
  const status = normalizeStatus(frontmatterRaw.status);
  const updated_at =
    frontmatterRaw.updated_at !== undefined
      ? normalizeUpdatedAt(frontmatterRaw.updated_at)
      : (options.fallbackUpdatedAt ?? new Date().toISOString());

  const metadata: NoteMetadata = {
    ...frontmatterRaw,
    title,
    domain,
    tags,
    status,
    updated_at,
  };

  return {
    path: relativePath,
    metadata,
    body,
    raw,
    wikilinks: extractWikilinks(body),
    contentHash: sha256(raw),
  };
}

export function serializeNoteMarkdown(
  metadata: NoteMetadata,
  body: string,
): string {
  const ordered: Record<string, unknown> = {
    title: metadata.title,
    domain: metadata.domain,
    tags: metadata.tags,
    status: metadata.status,
    updated_at: metadata.updated_at,
  };

  for (const [key, value] of Object.entries(metadata)) {
    if (!(key in ordered) && value !== undefined) {
      ordered[key] = value;
    }
  }

  const yamlStr = stringifyYaml(ordered, { lineWidth: 120 }).trimEnd();
  const cleanBody = body.replace(/^\r?\n+/, "");
  return `---\n${yamlStr}\n---\n\n${cleanBody}${cleanBody.endsWith("\n") ? "" : "\n"}`;
}
