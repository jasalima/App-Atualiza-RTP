import { z } from 'zod';
import { muteRequest, requestReminders } from '@/lib/minute-reminders';
import { reminderRequest } from '@/lib/minute-reminders-access';
import { sameOrigin, travelError } from '@/lib/travel';
export const runtime = 'nodejs';

// Reminder state of one ata (per pending signer) and its pause switch:
// coordination and the person responsible for sending the atas.
export async function GET(request: Request) {
  try {
    const requestId = z.string().uuid().parse(new URL(request.url).searchParams.get('requestId'));
    const { projectId } = await reminderRequest(requestId);
    return Response.json(await requestReminders(requestId, projectId), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return travelError(error); }
}
export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const body = z.object({ requestId: z.string().uuid(), muted: z.boolean() }).parse(await request.json());
    const { projectId, session } = await reminderRequest(body.requestId);
    await muteRequest(body.requestId, projectId, session.user.id, body.muted);
    return Response.json(await requestReminders(body.requestId, projectId));
  } catch (error) { return travelError(error); }
}
