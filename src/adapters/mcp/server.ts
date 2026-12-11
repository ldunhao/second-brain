import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AppContainer } from "../../config/container.js";
import { NOTE_STATUSES, type NoteStatus } from "../../domain/index.js";

const statusEnum = z.enum(NOTE_STATUSES);

function jsonResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: message }, null, 2),
      },
    ],
  };
}

export function createSecondBrainMcpServer(container: AppContainer): McpServer {
  const { config, useCases } = container;
  const defaultNs = config.DEFAULT_NAMESPACE;

  const server = new McpServer({
    name: "second-brain",
    version: "0.1.0",
  });

  server.registerTool(
    "search_notes",
    {
      title: "Search Notes (Hybrid RAG)",
      description:
        "Hybrid semantic (pgvector) + lexical (PostgreSQL FTS) search fused with Reciprocal Rank Fusion (RRF). Supports filtering by domain, tags, and status.",
      inputSchema: {
        query: z.string().min(1).describe("Natural language query or exact keywords"),
        domain: z
          .string()
          .optional()
          .describe("Optional domain prefix filter, e.g. 'tech', 'projects', 'personal/travel', 'personal/wishlist'"),
        tags: z.array(z.string()).optional().describe("Optional list of tags that notes must contain"),
        status: statusEnum.optional().describe("Note status filter (default: active)"),
        limit: z.number().int().min(1).max(20).optional().describe("Maximum chunks to return (default: 5)"),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const res = await useCases.searchNotes.execute({
          namespace: defaultNs,
          query: args.query,
          ...(args.domain ? { domain: args.domain } : {}),
          ...(args.tags ? { tags: args.tags } : {}),
          ...(args.status ? { status: args.status as NoteStatus } : {}),
          ...(args.limit ? { limit: args.limit } : {}),
        });

        return jsonResult({
          query: res.query,
          count: res.results.length,
          results: res.results.map((hit) => ({
            path: hit.notePath,
            title: hit.noteTitle,
            domain: hit.domain,
            tags: hit.tags,
            status: hit.status,
            headingPath: hit.headingPath,
            chunkIndex: hit.chunkIndex,
            score: Number(hit.rrfScore.toFixed(6)),
            excerpt: hit.content,
          })),
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "explain_search",
    {
      title: "Explain Search (RAG Diagnostics)",
      description:
        "Runs the same hybrid RAG search as search_notes, returning separate vector cosine similarity, FTS score, individual ranks, final RRF score, and stage latency timings.",
      inputSchema: {
        query: z.string().min(1).describe("Query to diagnose"),
        domain: z.string().optional().describe("Optional domain filter"),
        tags: z.array(z.string()).optional().describe("Optional tags filter"),
        status: statusEnum.optional().describe("Note status filter (default: active)"),
        limit: z.number().int().min(1).max(20).optional().describe("Maximum chunks to return (default: 5)"),
        mode: z.enum(["hybrid", "vector", "fts"]).optional().describe("Retrieval mode (default: hybrid)"),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const res = await useCases.searchNotes.execute({
          namespace: defaultNs,
          query: args.query,
          ...(args.domain ? { domain: args.domain } : {}),
          ...(args.tags ? { tags: args.tags } : {}),
          ...(args.status ? { status: args.status as NoteStatus } : {}),
          ...(args.limit ? { limit: args.limit } : {}),
          ...(args.mode ? { mode: args.mode } : {}),
        });

        return jsonResult({
          query: res.query,
          mode: res.mode,
          timings: res.timings,
          results: res.results.map((hit, idx) => ({
            finalRank: idx + 1,
            path: hit.notePath,
            title: hit.noteTitle,
            domain: hit.domain,
            tags: hit.tags,
            headingPath: hit.headingPath,
            chunkIndex: hit.chunkIndex,
            rrfScore: Number(hit.rrfScore.toFixed(6)),
            vectorRank: hit.vectorRank,
            cosineSimilarity:
              hit.cosineSimilarity !== null ? Number(hit.cosineSimilarity.toFixed(6)) : null,
            ftsRank: hit.ftsRank,
            ftsScore: hit.ftsScore !== null ? Number(hit.ftsScore.toFixed(6)) : null,
            content: hit.content,
          })),
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "read_note",
    {
      title: "Read Note",
      description: "Reads a complete Markdown note, parsed YAML frontmatter, wikilinks, and content hash.",
      inputSchema: {
        path: z.string().min(1).describe("Relative vault path, e.g. 'personal/travel/japan-tokyo-kyoto.md'"),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const note = await useCases.readNote.execute(args.path);
        if (!note) {
          return errorResult(new Error(`Note not found: "${args.path}".`));
        }
        return jsonResult(note);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "write_note",
    {
      title: "Write Note",
      description:
        "Creates or overwrites a Markdown note in VAULT_PATH. Automatically snapshots existing content to .history/ before overwriting, syncs to storage, and enqueues RAG reindexing.",
      inputSchema: {
        path: z.string().min(1).describe("Relative note path, e.g. 'personal/wishlist/desk.md'"),
        content: z.string().describe("Markdown body (or full Markdown with YAML frontmatter)"),
        frontmatter: z
          .object({
            title: z.string().optional(),
            domain: z.string().optional(),
            tags: z.array(z.string()).optional(),
            status: statusEnum.optional(),
          })
          .optional()
          .describe("Optional YAML frontmatter overrides"),
        overwrite: z.boolean().optional().describe("Allow overwriting existing note (default: true)"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => {
      try {
        const result = await useCases.writeNote.execute({
          namespace: defaultNs,
          path: args.path,
          content: args.content,
          ...(args.frontmatter ? { frontmatter: args.frontmatter } : {}),
          ...(args.overwrite !== undefined ? { overwrite: args.overwrite } : {}),
        });
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "patch_note",
    {
      title: "Patch Note Section",
      description:
        "Appends to or replaces a specific Markdown heading section inside an existing note (creating the heading if absent), snapshotting the previous version to .history/.",
      inputSchema: {
        path: z.string().min(1).describe("Relative path of an existing note"),
        heading: z.string().min(1).describe("Target Markdown heading text (without leading #)"),
        content: z.string().min(1).describe("Markdown content to append or replace in that section"),
        mode: z.enum(["append", "replace"]).describe("Whether to append to or replace the section body"),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => {
      try {
        const result = await useCases.patchNote.execute({
          namespace: defaultNs,
          path: args.path,
          heading: args.heading,
          content: args.content,
          mode: args.mode,
        });
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "list_notes",
    {
      title: "List Notes",
      description:
        "Lists indexed notes filtered by domain, tags, or status without invoking the embedding model.",
      inputSchema: {
        domain: z.string().optional().describe("Optional domain prefix filter"),
        tags: z.array(z.string()).optional().describe("Optional tags filter"),
        status: statusEnum.optional().describe("Optional status filter"),
        limit: z.number().int().min(1).max(200).optional().describe("Max notes to return (default: 50)"),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const notes = await useCases.listNotes.execute({
          namespace: defaultNs,
          ...(args.domain ? { domain: args.domain } : {}),
          ...(args.tags ? { tags: args.tags } : {}),
          ...(args.status ? { status: args.status as NoteStatus } : {}),
          ...(args.limit ? { limit: args.limit } : {}),
        });
        return jsonResult({ count: notes.length, notes });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.registerTool(
    "archive_note",
    {
      title: "Archive Note (Soft Delete)",
      description:
        "Soft-deletes a note by moving it under archive/, removing it from the active RAG index and active object storage.",
      inputSchema: {
        path: z.string().min(1).describe("Relative path of the note to archive"),
      },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => {
      try {
        const result = await useCases.archiveNote.execute({
          namespace: defaultNs,
          path: args.path,
        });
        return jsonResult(result);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}
