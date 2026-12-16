import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/api";
import { env } from "@/lib/env";
import { addUpload } from "@/lib/queue";
import { planSchedule } from "@/lib/scheduler";

export const dynamic = "force-dynamic";

/**
 * Direct browser -> Vercel Blob upload for your own video files (bypasses the 4.5 MB
 * function body limit). Token generation requires a signed-in session; the completion
 * callback comes from Vercel and is verified by handleUpload itself.
 */
export async function POST(request: Request): Promise<NextResponse> {
  if (!env.blobToken) return NextResponse.json({ error: "Vercel Blob is not connected (BLOB_READ_WRITE_TOKEN)." }, { status: 503 });
  let body: HandleUploadBody;
  try {
    body = (await request.json()) as HandleUploadBody;
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  try {
    const json = await handleUpload({
      body,
      request,
      token: env.blobToken,
      onBeforeGenerateToken: async (pathname) => {
        if (!(await isAuthed())) throw new Error("Not signed in");
        if (!/^uploads\/[\w.\- ]{1,150}\.(mp4|mov|m4v|webm)$/i.test(pathname)) throw new Error("Only MP4/MOV/WEBM files are allowed");
        return {
          allowedContentTypes: ["video/mp4", "video/quicktime", "video/webm", "video/x-m4v"],
          maximumSizeInBytes: 300 * 1024 * 1024,
          addRandomSuffix: true,
        };
      },
      onUploadCompleted: async ({ blob }) => {
        // Called by Vercel after the upload (not reachable on localhost; the client also registers it).
        const name = blob.pathname.split("/").pop() ?? "upload.mp4";
        await addUpload(blob.url, blob.pathname, name.replace(/\.[^.]+$/, ""));
        await planSchedule();
      },
    });
    return NextResponse.json(json);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Upload failed" }, { status: 400 });
  }
}
