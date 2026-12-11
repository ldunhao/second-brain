const WIKILINK_REGEX = /\[\[([^[\]|#]+)(?:#[^[\]|]+)?(?:\|[^[\]]+)?\]\]/g;

export function extractWikilinks(markdown: string): string[] {
  const links = new Set<string>();
  const lines = markdown.split(/\r?\n/);
  let inCodeFence = false;

  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    // Strip inline code spans before scanning for wikilinks
    const withoutInlineCode = line.replace(/`[^`]*`/g, "");
    for (const match of withoutInlineCode.matchAll(WIKILINK_REGEX)) {
      const target = match[1]?.trim();
      if (target) {
        links.add(target);
      }
    }
  }

  return Array.from(links);
}
