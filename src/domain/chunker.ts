import { estimateTokens, type NoteChunkDraft, type ParsedNote } from "./note.js";

export interface ChunkOptions {
  maxChunkChars?: number;
  overlapChars?: number;
}

interface MarkdownSection {
  headingPath: string;
  content: string;
}

const HEADING_REGEX = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

function splitIntoSections(body: string, defaultTitle: string): MarkdownSection[] {
  const lines = body.split(/\r?\n/);
  const headingStack: { level: number; text: string }[] = [];
  const sections: MarkdownSection[] = [];

  let currentLines: string[] = [];
  let currentHeadingPath = defaultTitle;
  let inCodeFence = false;

  const flush = () => {
    const content = currentLines.join("\n").trim();
    if (content.length > 0) {
      sections.push({
        headingPath: currentHeadingPath,
        content,
      });
    }
    currentLines = [];
  };

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inCodeFence = !inCodeFence;
      currentLines.push(line);
      continue;
    }

    if (!inCodeFence) {
      const headingMatch = HEADING_REGEX.exec(line);
      if (headingMatch?.[1] && headingMatch[2]) {
        flush();
        const level = headingMatch[1].length;
        const text = headingMatch[2].trim();

        while (
          headingStack.length > 0 &&
          headingStack[headingStack.length - 1]!.level >= level
        ) {
          headingStack.pop();
        }
        headingStack.push({ level, text });
        currentHeadingPath = headingStack.map((h) => h.text).join(" > ");
        currentLines.push(line);
        continue;
      }
    }

    currentLines.push(line);
  }

  flush();
  return sections;
}

function splitPreservingCodeFences(sectionContent: string): string[] {
  const lines = sectionContent.split(/\r?\n/);
  const blocks: string[] = [];
  let buffer: string[] = [];
  let inCodeFence = false;

  const flushBuffer = () => {
    const text = buffer.join("\n").trim();
    if (text.length > 0) {
      blocks.push(text);
    }
    buffer = [];
  };

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (!inCodeFence) {
        flushBuffer();
        inCodeFence = true;
        buffer.push(line);
      } else {
        buffer.push(line);
        flushBuffer();
        inCodeFence = false;
      }
      continue;
    }

    if (!inCodeFence && line.trim() === "") {
      flushBuffer();
      continue;
    }

    buffer.push(line);
  }

  flushBuffer();
  return blocks;
}

function splitOversizedBlock(block: string, maxChars: number, overlapChars: number): string[] {
  if (block.length <= maxChars) return [block];

  const pieces: string[] = [];
  const step = Math.max(1, maxChars - Math.min(overlapChars, Math.floor(maxChars / 2)));
  let start = 0;

  while (start < block.length) {
    let end = Math.min(block.length, start + maxChars);
    if (end < block.length) {
      const lastBreak = Math.max(
        block.lastIndexOf("\n", end),
        block.lastIndexOf(". ", end),
        block.lastIndexOf(" ", end),
      );
      if (lastBreak > start + Math.floor(maxChars * 0.5)) {
        end = lastBreak + 1;
      }
    }

    const slice = block.slice(start, end).trim();
    if (slice.length > 0) {
      pieces.push(slice);
    }
    if (end >= block.length) break;
    start = Math.max(start + 1, end - Math.min(overlapChars, step));
  }

  return pieces;
}

function splitSectionIntoChunks(
  sectionContent: string,
  maxChars: number,
  overlapChars: number,
): string[] {
  if (sectionContent.length <= maxChars) {
    return [sectionContent];
  }

  const blocks = splitPreservingCodeFences(sectionContent);
  const chunks: string[] = [];
  let current = "";

  for (const block of blocks) {
    if (block.length > maxChars) {
      if (current.trim().length > 0) {
        chunks.push(current.trim());
        current = "";
      }
      const subPieces = splitOversizedBlock(block, maxChars, overlapChars);
      chunks.push(...subPieces);
      continue;
    }

    const candidate = current.length > 0 ? `${current}\n\n${block}` : block;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current.trim().length > 0) {
        chunks.push(current.trim());
      }
      const overlapPrefix =
        overlapChars > 0 && current.length > 0
          ? current.slice(Math.max(0, current.length - overlapChars)).trim()
          : "";
      const withOverlap =
        overlapPrefix.length > 0 && overlapPrefix.length + block.length + 2 <= maxChars
          ? `${overlapPrefix}\n\n${block}`
          : block;
      current = withOverlap;
    }
  }

  if (current.trim().length > 0) {
    chunks.push(current.trim());
  }

  return chunks;
}

export function buildContextualText(
  note: ParsedNote,
  headingPath: string,
  chunkContent: string,
): string {
  const tagsLine =
    note.metadata.tags.length > 0 ? ` | Tags: ${note.metadata.tags.join(", ")}` : "";
  return [
    `Title: ${note.metadata.title}`,
    `Domain: ${note.metadata.domain}${tagsLine}`,
    `Section: ${headingPath}`,
    "---",
    chunkContent,
  ].join("\n");
}

export function chunkMarkdownNote(
  note: ParsedNote,
  options: ChunkOptions = {},
): NoteChunkDraft[] {
  const maxChars = options.maxChunkChars ?? 1500;
  const overlapChars = options.overlapChars ?? 200;

  const sections = splitIntoSections(note.body, note.metadata.title);
  if (sections.length === 0) {
    const fallbackContent = note.metadata.title;
    const contextualText = buildContextualText(note, note.metadata.title, fallbackContent);
    return [
      {
        chunkIndex: 0,
        headingPath: note.metadata.title,
        content: fallbackContent,
        contextualText,
        tokenEstimate: estimateTokens(contextualText),
      },
    ];
  }

  const drafts: NoteChunkDraft[] = [];
  let chunkIndex = 0;

  for (const section of sections) {
    const pieces = splitSectionIntoChunks(section.content, maxChars, overlapChars);
    for (const piece of pieces) {
      const contextualText = buildContextualText(note, section.headingPath, piece);
      drafts.push({
        chunkIndex,
        headingPath: section.headingPath,
        content: piece,
        contextualText,
        tokenEstimate: estimateTokens(contextualText),
      });
      chunkIndex += 1;
    }
  }

  return drafts;
}
