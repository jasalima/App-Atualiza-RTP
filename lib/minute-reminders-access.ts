import { requireModule } from './modules';
import { sql } from './db';

/**
 * Who adjusts the automatic reminders of a project's atas: the coordination (and the
 * administration) and the person responsible for sending the atas ("Envio das atas pelo
 * WhatsApp"), whose number sends the reminders, even with a signature-only account.
 */
export async function requireReminderManager(projectId: string) {
  const session = await requireModule(projectId, 'minutes');
  if (session.role === 'admin' || session.role === 'coordinator') return session;
  const [grant] = await sql`SELECT 1 FROM user_modules WHERE auth_user_id=${session.user.id} AND project_id=${projectId}::uuid AND module='minutes_sender'`;
  if (!grant) throw Object.assign(new Error('Somente a coordenação e o responsável pelo envio das atas ajustam a cobrança automática.'), { status: 403 });
  return session;
}
/** The project of a signature request of an ata, for the per-ata reminder switch. */
export async function reminderRequest(requestId: string) {
  const [row] = await sql`SELECT project_id,source_kind FROM signature_requests WHERE id=${requestId}::uuid`;
  if (!row) throw Object.assign(new Error('Solicitação de assinatura não encontrada.'), { status: 404 });
  if (row.source_kind !== 'minutes') throw Object.assign(new Error('A cobrança automática vale para as atas.'), { status: 400 });
  const projectId = String(row.project_id);
  return { projectId, session: await requireReminderManager(projectId) };
}
