/**
 * POST /api/code-intelligence/sync
 *
 * Pretends to clone the GitHub repo, then immediately marks the index as
 * "ready" by reading the local `files/` folder.
 */

import { NextRequest, NextResponse } from "next/server";
import { FILES_DIR, STORE_REGISTRY, readFilesFromDisk, type StoreRecord } from "../_lib";
import { randomUUID } from "crypto";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const projectId: string = body.frontend_project_id ?? "default";
  const repoFullName: string = body.repo_full_name ?? "local/files";

  // Mark as indexing first (UI will see this briefly on next poll)
  const now = new Date().toISOString();
  const record: StoreRecord = {
    id: randomUUID(),
    frontend_project_id: projectId,
    repo_full_name: repoFullName,
    store_name: `local-${projectId}`,
    file_count: 0,
    status: "indexing",
    last_synced_at: now,
    created_at: now,
  };
  STORE_REGISTRY.set(projectId, record);

  // Read the files immediately — simulate "clone + index" finishing
  try {
    const files = readFilesFromDisk();
    if (!files.length) {
      throw new Error(`No files found at ${FILES_DIR}. Check the files/ folder exists.`);
    }
    record.file_count = files.length;
    record.status = "ready";
    record.last_synced_at = new Date().toISOString();
    STORE_REGISTRY.set(projectId, { ...record });
  } catch (err: unknown) {
    record.status = "error";
    record.error_message = err instanceof Error ? err.message : String(err);
    STORE_REGISTRY.set(projectId, { ...record });
  }

  return NextResponse.json({
    status: record.status,
    repo: repoFullName,
    message:
      record.status === "ready"
        ? `✓ Cloned "${repoFullName}" and indexed ${record.file_count} files from local store.`
        : `Indexing failed: ${record.error_message}`,
  });
}
