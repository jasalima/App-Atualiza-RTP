import { z } from 'zod';
import { muteRequest, requestReminders } from '@/lib/minute-reminders';
import { requestAccess } from '@/lib/signatures';
import { sameOrigin, travelError } from '@/lib/travel';
export const runtime = 'nodejs';

async function managed(requestId: string) {
  const access = await requestAccess(requestId);
  if (!access.manager) throw Object.assign(new Error('Somente a coordenação gerencia as cobranças de assinatura.'), { status: 403 });
  if (access.request.source_kind !== 'minutes') throw Object.assign(new Error('A cobrança automática vale para as atas.'), { status: 400 });
  return { access, projectId: String(access.request.project_id) };
}
// Reminder state of one ata (per pending signer) and its pause switch.
export async function GET(request: Request) {
  try {
    const requestId = z.string().uuid().parse(new URL(request.url).searchParams.get('requestId'));
    const { projectId } = await managed(requestId);
    return Response.json(await requestReminders(requestId, projectId), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return travelError(error); }
}
export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const body = z.object({ requestId: z.string().uuid(), muted: z.boolean() }).parse(await request.json());
    const { access, projectId } = await managed(body.requestId);
    await muteRequest(body.requestId, projectId, access.user.id, body.muted);
    return Response.json(await requestReminders(body.requestId, projectId));
  } catch (error) { return travelError(error); }
}
