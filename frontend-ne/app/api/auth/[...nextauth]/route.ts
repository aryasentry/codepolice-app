/**
 * This route is no longer used.
 * GitHub OAuth is handled entirely by the FastAPI backend at /auth/github.
 * Kept as a placeholder to avoid 404s from any lingering next-auth calls.
 */
import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json({ error: "Auth is handled by the backend" }, { status: 404 });
}

export async function POST() {
  return NextResponse.json({ error: "Auth is handled by the backend" }, { status: 404 });
}
