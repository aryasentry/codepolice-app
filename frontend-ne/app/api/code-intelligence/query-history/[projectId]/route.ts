/**
 * GET /api/code-intelligence/query-history/[projectId]
 *
 * Query history stored in-memory during the server session.
 */

import { NextRequest, NextResponse } from "next/server";

const queryHistory = new Map<string, Record<string, unknown>[]>();

export function saveQuery(projectId: string, entry: Record<string, unknown>) {
  const arr = queryHistory.get(projectId) ?? [];
  arr.unshift(entry);
  queryHistory.set(projectId, arr.slice(0, 100));
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await params;
  const results = queryHistory.get(projectId) ?? [];
  return NextResponse.json({ results });
}
