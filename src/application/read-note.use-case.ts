import {
  normalizeNotePath,
  parseNoteMarkdown,
  type NoteMetadata,
} from "../domain/index.js";
import type { VaultPort } from "../ports/index.js";

export interface ReadNoteOutput {
  path: string;
  metadata: NoteMetadata;
  body: string;
  raw: string;
  wikilinks: string[];
  contentHash: string;
}

export class ReadNoteUseCase {
  constructor(private readonly vault: VaultPort) {}

  async execute(notePath: string): Promise<ReadNoteOutput | null> {
    const normalizedPath = normalizeNotePath(notePath, { allowArchive: true });
    const file = await this.vault.read(normalizedPath);
    if (!file) return null;

    const parsed = parseNoteMarkdown(normalizedPath, file.content, {
      fallbackUpdatedAt: new Date(file.mtimeMs).toISOString(),
    });

    return {
      path: parsed.path,
      metadata: parsed.metadata,
      body: parsed.body,
      raw: parsed.raw,
      wikilinks: parsed.wikilinks,
      contentHash: file.contentHash,
    };
  }
}
