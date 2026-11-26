import { z } from 'zod';
import { requireReminderManager } from '@/lib/minute-reminders-access';
import { reminderOverview, reminderSettingsInput, runReminders, saveReminderSettings } from '@/lib/minute-reminders';
import { rateLimit } from '@/lib/rate-limit';
import { sameOrigin, travelError } from '@/lib/travel';
export const runtime = 'nodejs';
const noStore = { 'Cache-Control': 'private, no-store' };

// Recurring reminders of pending ata signatures: settings, queue and history (coordination and the person responsible for sending the atas).
export async function GET(request: Request) {
  try {
    const projectId = z.string().uuid().parse(new URL(request.url).searchParams.get('projectId'));
    await requireReminderManager(projectId);
    return Response.json(await reminderOverview(projectId), { headers: noStore });
  } catch (error) { return travelError(error); }
}
export async function PUT(request: Request) {
  try {
    sameOrigin(request);
    const parsed = reminderSettingsInput.safeParse(await request.json());
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? 'Confira os campos informados.' }, { status: 400 });
    const { user } = await requireReminderManager(parsed.data.projectId);
    await saveReminderSettings(parsed.data, user.id);
    return Response.json(await reminderOverview(parsed.data.projectId), { headers: noStore });
  } catch (error) { return travelError(error); }
}
// "Enviar agora": the reminders already due today, without waiting for the daily run.
export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const { projectId } = z.object({ projectId: z.string().uuid() }).parse(await request.json());
    await requireReminderManager(projectId);
    await rateLimit(request, 'minute-reminders-run', 3);
    const summary = await runReminders({ trigger: 'manual', projectIds: [projectId] });
    return Response.json({ summary, overview: await reminderOverview(projectId) }, { headers: noStore });
  } catch (error) { return travelError(error); }
}
