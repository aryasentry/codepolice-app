/**
 * GET /api/code-intelligence/status/[projectId]
 *
 * Returns the current index stores for a project.
 * If no sync has been triggered yet, returns an empty list.
 */

import { NextRequest, NextResponse } from "next/server";
import { STORE_REGISTRY } from "../../_lib";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ projectId: string }> }
) {
  const { projectId } = await params;
  const record = STORE_REGISTRY.get(projectId);
  return NextResponse.json({ stores: record ? [record] : [] });
}
