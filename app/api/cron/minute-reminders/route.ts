import { timingSafeEqual } from 'node:crypto';
import { runReminders } from '@/lib/minute-reminders';
export const runtime = 'nodejs';

// Daily run of the ata signature reminders (vercel.json "schedules", 9h in São Paulo).
// Public path: only Vercel's scheduler knows CRON_SECRET, sent as "Authorization: Bearer …".
function authorized(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || secret.length < 16) return false;
  const given = Buffer.from(request.headers.get('authorization') ?? ''), expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
export async function GET(request: Request) {
  if (!authorized(request)) return Response.json({ error: 'Não autorizado.' }, { status: 401 });
  try {
    const summary = await runReminders({ trigger: 'schedule' });
    console.log('Cobrança de assinaturas das atas:', JSON.stringify(summary));
    return Response.json(summary);
  } catch (error) {
    console.error('Falha na cobrança de assinaturas das atas:', (error as Error).message);
    return Response.json({ error: 'Falha na execução.' }, { status: 500 });
  }
}
