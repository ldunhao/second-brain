import {
  normalizeNotePath,
  parseNoteMarkdown,
  patchMarkdownSection,
  type PatchMode,
} from "../domain/index.js";
import type { VaultPort } from "../ports/index.js";
import type { WriteNoteOutput, WriteNoteUseCase } from "./write-note.use-case.js";

export interface PatchNoteInput {
  namespace: string;
  path: string;
  heading: string;
  content: string;
  mode: PatchMode;
}

export class PatchNoteUseCase {
  constructor(
    private readonly vault: VaultPort,
    private readonly writeNote: WriteNoteUseCase,
  ) {}

  async execute(input: PatchNoteInput): Promise<WriteNoteOutput> {
    const normalizedPath = normalizeNotePath(input.path, { allowArchive: false });
    const existing = await this.vault.read(normalizedPath);
    if (!existing) {
      throw new Error(`Cannot patch missing note: "${normalizedPath}".`);
    }

    const parsed = parseNoteMarkdown(normalizedPath, existing.content);
    const patchedBody = patchMarkdownSection(
      parsed.body,
      input.heading,
      input.content,
      input.mode,
    );

    return this.writeNote.execute({
      namespace: input.namespace,
      path: normalizedPath,
      content: patchedBody,
      frontmatter: parsed.metadata,
      overwrite: true,
    });
  }
}
