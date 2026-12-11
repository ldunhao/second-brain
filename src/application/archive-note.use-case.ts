import { normalizeNotePath } from "../domain/index.js";
import type { StoragePort, VaultPort, VectorSearchPort } from "../ports/index.js";

export interface ArchiveNoteInput {
  namespace: string;
  path: string;
}

export interface ArchiveNoteOutput {
  path: string;
  archivedPath: string;
}

export class ArchiveNoteUseCase {
  constructor(
    private readonly vault: VaultPort,
    private readonly storage: StoragePort,
    private readonly search: VectorSearchPort,
  ) {}

  async execute(input: ArchiveNoteInput): Promise<ArchiveNoteOutput> {
    const normalizedPath = normalizeNotePath(input.path, { allowArchive: false });
    const { archivedPath } = await this.vault.archive(normalizedPath);

    await this.search.deleteNote(input.namespace, normalizedPath);
    await this.storage.deleteObject(`${input.namespace}/${normalizedPath}`);

    return {
      path: normalizedPath,
      archivedPath,
    };
  }
}
