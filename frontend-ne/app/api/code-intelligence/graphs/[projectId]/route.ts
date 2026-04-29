/**
 * GET /api/code-intelligence/graphs/[projectId]
 * GET /api/code-intelligence/graphs/[projectId]/[graphId]
 *
 * Graph history is stored in-memory during the server session.
 */

import { NextRequest, NextResponse } from "next/server";

// Simple in-process graph history store: projectId → graph[]
const graphHistory = new Map<string, Record<string, unknown>[]>();

export function saveGraph(projectId: string, graph: Record<string, unknown>) {
  const arr = graphHistory.get(projectId) ?? [];
  arr.unshift(graph);
  graphHistory.set(projectId, arr.slice(0, 50));
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await params;
  const graphs = graphHistory.get(projectId) ?? [];
  return NextResponse.json({ graphs });
}
