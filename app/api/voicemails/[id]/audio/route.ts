import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { fetchRecordingAudio, getVoicemail, markVoicemailListened } from "@/lib/voice/voicemail";

export const dynamic = "force-dynamic";

/**
 * Authenticated voicemail playback. Membership is required, the audio is
 * fetched server-side from Twilio (recording URLs and credentials never reach
 * the client), and the response is never cached.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "view_conversations");
    const { id } = await context.params;
    const voicemail = await getVoicemail(access.business.id, id);
    if (!voicemail?.recordingSid) return noStoreJson({ error: "Recording not found.", code: "NOT_FOUND" }, 404);
    const audio = await fetchRecordingAudio(voicemail.recordingSid);
    if (!audio.ok) return noStoreJson({ error: "Recording could not be loaded.", code: "AUDIO_UNAVAILABLE" }, 502);
    await markVoicemailListened(access.business.id, id, user.id).catch(() => undefined);
    return new Response(audio.body, {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "private, no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Referrer-Policy": "no-referrer",
        "Content-Disposition": 'inline; filename="voicemail.mp3"',
      },
    });
  });
}
