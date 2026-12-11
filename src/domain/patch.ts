export type PatchMode = "append" | "replace";

const HEADING_REGEX = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

export function patchMarkdownSection(
  body: string,
  heading: string,
  content: string,
  mode: PatchMode,
): string {
  const normalizedTarget = heading.trim().toLowerCase();
  if (!normalizedTarget) {
    throw new Error("Heading cannot be empty.");
  }

  const lines = body.split(/\r?\n/);
  let inCodeFence = false;
  let matchStartLine = -1;
  let matchLevel = 2;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*(```|~~~)/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    const match = HEADING_REGEX.exec(line);
    if (match?.[1] && match[2] && match[2].trim().toLowerCase() === normalizedTarget) {
      matchStartLine = i;
      matchLevel = match[1].length;
      break;
    }
  }

  const cleanContent = content.trim();

  if (matchStartLine === -1) {
    const trimmedBody = body.trimEnd();
    const newSection = `## ${heading.trim()}\n\n${cleanContent}\n`;
    return trimmedBody.length > 0 ? `${trimmedBody}\n\n${newSection}` : newSection;
  }

  // Find end of matched section (next heading with level <= matchLevel)
  let sectionEndLine = lines.length;
  inCodeFence = false;
  for (let i = matchStartLine + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*(```|~~~)/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    const match = HEADING_REGEX.exec(line);
    if (match?.[1] && match[1].length <= matchLevel) {
      sectionEndLine = i;
      break;
    }
  }

  const before = lines.slice(0, matchStartLine + 1);
  const existingSectionLines = lines.slice(matchStartLine + 1, sectionEndLine);
  const after = lines.slice(sectionEndLine);

  const existingBody = existingSectionLines.join("\n").trim();
  const updatedSectionBody =
    mode === "replace" || existingBody.length === 0
      ? cleanContent
      : `${existingBody}\n${cleanContent}`;

  const parts: string[] = [before.join("\n"), "", updatedSectionBody];
  if (after.length > 0) {
    parts.push("", after.join("\n"));
  }

  return `${parts.join("\n").trimEnd()}\n`;
}
