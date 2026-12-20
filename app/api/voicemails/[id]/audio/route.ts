import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { fetchRecordingAudio, getVoicemail } from "@/lib/voice/voicemail";

export const dynamic = "force-dynamic";

/**
 * Authenticated, read-only voicemail playback. Membership is required, the
 * audio is fetched server-side from Twilio (recording URLs and credentials
 * never reach the client), and the response is never cached. Listening state
 * is updated explicitly via POST /api/voicemails/[id]/listened.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return noStoreJson({ error: "Forbidden.", code: "BAD_ORIGIN" }, 403);
  }
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "view_conversations");
    const { id } = await context.params;
    const voicemail = await getVoicemail(access.business.id, id);
    if (!voicemail?.recordingSid) return noStoreJson({ error: "Recording not found.", code: "NOT_FOUND" }, 404);
    const audio = await fetchRecordingAudio(voicemail.recordingSid);
    if (!audio.ok) return noStoreJson({ error: "Recording could not be loaded.", code: "AUDIO_UNAVAILABLE" }, 502);
    return new Response(audio.body, {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "private, no-store, max-age=0",
        "Pragma": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Referrer-Policy": "no-referrer",
        "Content-Disposition": 'inline; filename="voicemail.mp3"',
      },
    });
  });
}
