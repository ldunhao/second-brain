import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizeNotePath, sha256 } from "../../domain/index.js";
import type { VaultFile, VaultFileMeta, VaultPort, WriteVaultResult } from "../../ports/index.js";

export class LocalFilesystemVaultAdapter implements VaultPort {
  private readonly rootDir: string;

  constructor(vaultPath: string) {
    this.rootDir = path.resolve(vaultPath);
  }

  getRootPath(): string {
    return this.rootDir;
  }

  private resolveSafePath(relativePath: string, allowArchive = false): {
    normalized: string;
    absolute: string;
  } {
    const normalized = normalizeNotePath(relativePath, { allowArchive });
    const absolute = path.resolve(this.rootDir, normalized);
    if (!absolute.startsWith(`${this.rootDir}${path.sep}`)) {
      throw new Error(`Resolved path escapes vault root: "${relativePath}".`);
    }
    return { normalized, absolute };
  }

  async read(relativePath: string): Promise<VaultFile | null> {
    const { normalized, absolute } = this.resolveSafePath(relativePath, true);
    try {
      const [content, info] = await Promise.all([readFile(absolute, "utf8"), stat(absolute)]);
      return {
        path: normalized,
        content,
        mtimeMs: Math.trunc(info.mtimeMs),
        contentHash: sha256(content),
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw err;
    }
  }

  async write(
    relativePath: string,
    content: string,
    options: { snapshot?: boolean } = {},
  ): Promise<WriteVaultResult> {
    const { normalized, absolute } = this.resolveSafePath(relativePath, false);
    await mkdir(path.dirname(absolute), { recursive: true });

    let snapshotPath: string | undefined;
    if (options.snapshot !== false) {
      const existing = await this.read(normalized);
      if (existing && existing.content !== content) {
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const histRel = path.posix.join(".history", normalized, `${stamp}.md`);
        const histAbs = path.resolve(this.rootDir, histRel);
        await mkdir(path.dirname(histAbs), { recursive: true });
        await writeFile(histAbs, existing.content, "utf8");
        snapshotPath = histRel;
      }
    }

    const tmpName = `.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;
    const tmpAbs = path.join(path.dirname(absolute), tmpName);
    await writeFile(tmpAbs, content, "utf8");
    await rename(tmpAbs, absolute);

    const info = await stat(absolute);
    return {
      path: normalized,
      contentHash: sha256(content),
      mtimeMs: Math.trunc(info.mtimeMs),
      ...(snapshotPath ? { snapshotPath } : {}),
    };
  }

  async archive(relativePath: string): Promise<{ archivedPath: string }> {
    const { normalized, absolute } = this.resolveSafePath(relativePath, false);
    const archivedPath = path.posix.join("archive", normalized);
    const archivedAbs = path.resolve(this.rootDir, archivedPath);

    const existing = await this.read(normalized);
    if (!existing) {
      throw new Error(`Note not found: "${normalized}".`);
    }

    await mkdir(path.dirname(archivedAbs), { recursive: true });
    await rename(absolute, archivedAbs);
    return { archivedPath };
  }

  async listFiles(): Promise<VaultFileMeta[]> {
    await mkdir(this.rootDir, { recursive: true });
    const results: VaultFileMeta[] = [];

    const walk = async (dirAbs: string, relPrefix: string): Promise<void> => {
      const entries = await readdir(dirAbs, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (rel === "archive" || rel.startsWith("archive/")) continue;

        const fullAbs = path.join(dirAbs, entry.name);
        if (entry.isDirectory()) {
          await walk(fullAbs, rel);
        } else if (entry.isFile() && entry.name.endsWith(".md")) {
          const info = await stat(fullAbs);
          results.push({
            path: rel,
            mtimeMs: Math.trunc(info.mtimeMs),
          });
        }
      }
    };

    await walk(this.rootDir, "");
    results.sort((a, b) => a.path.localeCompare(b.path));
    return results;
  }
}
