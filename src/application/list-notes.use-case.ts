import type { ListNotesFilter, NoteSummary, VectorSearchPort } from "../ports/index.js";

export class ListNotesUseCase {
  constructor(private readonly search: VectorSearchPort) {}

  async execute(filter: ListNotesFilter): Promise<NoteSummary[]> {
    return this.search.listNotes(filter);
  }
}
