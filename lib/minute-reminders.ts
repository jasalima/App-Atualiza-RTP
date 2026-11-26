import { z } from 'zod';
import { sql } from './db';
import { signerCandidates, signLink } from './signatures';
import { externalRecipient, renewExpiredGuestInvitations } from './external-signatures';
import { moduleSender } from './whatsapp-connections';
import { emailConfig, sendEmail, textToHtml as toHtml } from '../server/services/resend';
import {
  DEFAULT_REMINDER_SETTINGS, isWeekend, planReminders, reminderMessage, reminderSubject, slotDueDay, spDay,
  type PendingSlot, type PlannedReminder, type ReminderItem, type ReminderSettings
} from './minute-reminders-plan';

// Recurring reminders to the participants who have not signed an ata yet. A daily run (vercel.json
// "schedules") sends each person one message, through the WhatsApp that sends the atas and, if
// enabled, by e-mail, naming every ata still pending for them. A signature takes the ata out of
// the next message at once, because only pending signatures of open requests are ever read.

export const reminderSettingsInput = z.object({
  projectId: z.string().uuid(), enabled: z.boolean(), intervalDays: z.number().int().min(1, 'A frequência mínima é de 1 dia.').max(30, 'A frequência máxima é de 30 dias.'),
  maxReminders: z.number().int().min(0).max(30), businessDaysOnly: z.boolean(), sendEmail: z.boolean()
});

const ROW_SETTINGS = (r: Record<string, unknown> | undefined): ReminderSettings => r ? {
  enabled: Boolean(r.enabled), intervalDays: Number(r.interval_days), maxReminders: Number(r.max_reminders), businessDaysOnly: Boolean(r.business_days_only), sendEmail: Boolean(r.send_email)
} : { ...DEFAULT_REMINDER_SETTINGS };

export async function reminderSettings(projectId: string) {
  const [row] = await sql`SELECT * FROM minute_reminder_settings WHERE project_id=${projectId}::uuid`;
  return { ...ROW_SETTINGS(row), saved: Boolean(row), updatedAt: row ? new Date(row.updated_at as string).toISOString() : null };
}
export async function saveReminderSettings(input: z.infer<typeof reminderSettingsInput>, userId: string) {
  await sql.transaction([
    sql`INSERT INTO minute_reminder_settings(project_id,enabled,interval_days,max_reminders,business_days_only,send_email,updated_by)
      VALUES(${input.projectId}::uuid,${input.enabled},${input.intervalDays},${input.maxReminders},${input.businessDaysOnly},${input.sendEmail},${userId})
      ON CONFLICT(project_id) DO UPDATE SET enabled=EXCLUDED.enabled,interval_days=EXCLUDED.interval_days,max_reminders=EXCLUDED.max_reminders,
        business_days_only=EXCLUDED.business_days_only,send_email=EXCLUDED.send_email,updated_by=EXCLUDED.updated_by,updated_at=now()`,
    sql`INSERT INTO audit_logs(user_id,project_id,action,entity_type,entity_id,metadata) VALUES(${userId},${input.projectId}::uuid,'reminder_settings','project',${input.projectId},
      ${JSON.stringify({ enabled: input.enabled, intervalDays: input.intervalDays, maxReminders: input.maxReminders, businessDaysOnly: input.businessDaysOnly, sendEmail: input.sendEmail })}::jsonb)`
  ]);
}

type Slot = PendingSlot & { projectId: string; createdBy: string; guest: boolean; guestPhone: string; guestEmail: string };
/**
 * Pending signatures of the atas still collecting them: open request, active version, ata neither
 * cancelled nor deleted. Externals are grouped by WhatsApp number (each ata gives them a new id).
 */
async function pendingSlots(where: { projectIds?: string[]; requestId?: string }): Promise<Slot[]> {
  const projects = where.projectIds ?? null, request = where.requestId ?? null;
  const rows = await sql`SELECT s.id AS signer_id,s.auth_user_id,s.name,r.id AS request_id,r.project_id,r.label,r.created_at AS sent_at,r.created_by,
      e.phone AS guest_phone,(e.signer_id IS NOT NULL) AS guest,(mu.request_id IS NOT NULL) AS muted,rem.last_at,coalesce(rem.n,0) AS reminders,
      (SELECT count(*) FROM signature_signers x WHERE x.request_id=r.id) AS total,
      (SELECT count(*) FROM signature_signers x WHERE x.request_id=r.id AND x.status='signed') AS signed,
      CASE WHEN e.signer_id IS NOT NULL THEN coalesce(
        (SELECT nullif(trim(sc.email),'') FROM scholars sc WHERE sc.project_id=r.project_id AND sc.deleted_at IS NULL AND sc.cpf=e.cpf LIMIT 1),
        (SELECT nullif(trim(p.email),'') FROM meeting_minute_participants p WHERE p.minute_id=m.id AND regexp_replace(p.cpf,'\\D','','g')=e.cpf LIMIT 1)) END AS guest_email
    FROM signature_signers s
    JOIN signature_requests r ON r.id=s.request_id
    JOIN meeting_minute_versions v ON v.id=r.source_id
    JOIN meeting_minutes m ON m.id=v.minute_id
    LEFT JOIN external_signature_access e ON e.signer_id=s.id
    LEFT JOIN signature_reminder_mutes mu ON mu.request_id=r.id
    LEFT JOIN LATERAL (SELECT max(x.created_at) AS last_at,count(*) AS n FROM signature_reminders x WHERE x.status='sent' AND x.signer_ids @> ARRAY[s.id]) rem ON true
    WHERE r.source_kind='minutes' AND r.mode='parallel' AND r.status='pending' AND s.status='pending'
      AND v.status='active' AND m.deleted_at IS NULL AND m.status<>'cancelled'
      AND (${projects}::uuid[] IS NULL OR r.project_id=ANY(${projects}::uuid[]))
      AND (${request}::uuid IS NULL OR r.id=${request}::uuid)
    ORDER BY r.created_at`;
  return rows.map((r) => {
    const guest = Boolean(r.guest), guestPhone = String(r.guest_phone ?? '');
    return {
      signerId: String(r.signer_id), requestId: String(r.request_id), projectId: String(r.project_id), createdBy: String(r.created_by),
      recipientKey: guest ? `phone:${guestPhone}` : String(r.auth_user_id), name: String(r.name), label: String(r.label),
      sentAt: new Date(r.sent_at as string).toISOString(), lastReminderAt: r.last_at ? new Date(r.last_at as string).toISOString() : null,
      reminders: Number(r.reminders), muted: Boolean(r.muted), signed: Number(r.signed), total: Number(r.total),
      guest, guestPhone, guestEmail: String(r.guest_email ?? '')
    };
  });
}

type Candidate = Awaited<ReturnType<typeof signerCandidates>>[number];
/** Where a person can be reached: their account (accounts) or the record of the guest link (externals). */
function contactOf(plan: PlannedReminder, people: Map<string, Candidate>) {
  const first = plan.slots[0] as Slot;
  if (first.guest) return { phone: first.guestPhone, email: first.guestEmail, firstAccess: false, guest: true, problem: '' };
  const account = people.get(plan.recipientKey);
  if (!account) return { phone: '', email: '', firstAccess: false, guest: false, problem: 'sem acesso ativo ao projeto' };
  return { phone: account.phone, email: account.email, firstAccess: account.pendingFirstAccess, guest: false, problem: '' };
}
const masked = (phone: string) => `•••• ${phone.replace(/\D/g, '').slice(-4)}`;
const waNumber = (phone: string) => { const d = phone.replace(/\D/g, ''); return d.length === 10 || d.length === 11 ? `55${d}` : d; };

/** Settings, who will be reminded and when, and the latest reminders: the screen of the coordination. */
export async function reminderOverview(projectId: string) {
  const settings = await reminderSettings(projectId), today = spDay(new Date());
  const [slots, people, history] = await Promise.all([
    pendingSlots({ projectIds: [projectId] }),
    signerCandidates(projectId).then((list) => new Map(list.map((p) => [p.authUserId, p]))),
    sql`SELECT recipient_name,to_char(day,'YYYY-MM-DD') AS day,cardinality(request_ids) AS atas,channels,status,detail,trigger,created_at FROM signature_reminders WHERE project_id=${projectId}::uuid ORDER BY created_at DESC LIMIT 40`
  ]);
  const plan = planReminders(slots, settings, today);
  const email = emailConfig();
  return {
    settings, today,
    scheduler: { ready: Boolean(process.env.CRON_SECRET?.trim()) }, email: { ready: email.ready, from: email.from },
    queue: plan.map((p) => {
      const c = contactOf(p, people);
      return {
        name: p.name, external: c.guest, dueDay: p.dueDay, due: p.due, lastReminderAt: p.lastReminderAt,
        hasPhone: Boolean(c.phone), hasEmail: Boolean(c.email), problem: c.problem || (!c.phone && !(settings.sendEmail && c.email) ? 'sem WhatsApp cadastrado' : ''),
        atas: p.slots.map((x) => ({ requestId: x.requestId, label: x.label, sentAt: x.sentAt, reminders: x.reminders }))
      };
    }),
    // Pending signatures that will not be reminded (paused ata or limit reached).
    stopped: slots.filter((x) => !slotDueDay(x, settings)).map((x) => ({ name: x.name, label: x.label, reason: x.muted ? 'ata com cobrança pausada' : 'limite de lembretes atingido' })),
    history: history.map((h) => ({
      name: String(h.recipient_name), day: String(h.day), atas: Number(h.atas),
      channels: (h.channels ?? []) as string[], status: String(h.status), detail: h.detail ? String(h.detail) : null, trigger: String(h.trigger), at: new Date(h.created_at as string).toISOString()
    }))
  };
}

/** Reminder state of one ata, per pending signer, for the signature panel. */
export async function requestReminders(requestId: string, projectId: string) {
  const settings = await reminderSettings(projectId);
  const [mute] = await sql`SELECT muted_at FROM signature_reminder_mutes WHERE request_id=${requestId}::uuid`;
  const slots = await pendingSlots({ requestId });
  return {
    enabled: settings.enabled, intervalDays: settings.intervalDays, maxReminders: settings.maxReminders, muted: Boolean(mute),
    signers: Object.fromEntries(slots.map((x) => [x.signerId, { reminders: x.reminders, lastReminderAt: x.lastReminderAt, nextDay: settings.enabled ? slotDueDay(x, settings) : null }]))
  };
}
export async function muteRequest(requestId: string, projectId: string, userId: string, muted: boolean) {
  await sql.transaction([
    muted ? sql`INSERT INTO signature_reminder_mutes(request_id,muted_by) VALUES(${requestId}::uuid,${userId}) ON CONFLICT(request_id) DO NOTHING`
      : sql`DELETE FROM signature_reminder_mutes WHERE request_id=${requestId}::uuid`,
    sql`INSERT INTO audit_logs(user_id,project_id,action,entity_type,entity_id) VALUES(${userId},${projectId}::uuid,${muted ? 'mute_reminders' : 'unmute_reminders'},'signature_request',${requestId})`
  ]);
}

export type RunSummary = { projects: number; sent: number; failed: number; skipped: number; already: number; deferred: number };
/**
 * Sends the reminders due today. Safe to run more than once a day: the (project, person, day) key
 * lets only the first run message someone; a failed or skipped attempt may be retried the same day
 * (after reconnecting the WhatsApp, for instance) and a run interrupted mid-send after 15 minutes.
 */
export async function runReminders(o: { trigger: 'schedule' | 'manual'; projectIds?: string[]; now?: Date; deadline?: number }): Promise<RunSummary> {
  const now = o.now ?? new Date(), today = spDay(now), deadline = o.deadline ?? Date.now() + 45_000;
  const configured = await sql`SELECT s.*,p.title,p.agreement FROM minute_reminder_settings s JOIN projects p ON p.id=s.project_id
    WHERE s.enabled AND p.deleted_at IS NULL AND (${o.projectIds ?? null}::uuid[] IS NULL OR s.project_id=ANY(${o.projectIds ?? null}::uuid[]))`;
  const summary: RunSummary = { projects: 0, sent: 0, failed: 0, skipped: 0, already: 0, deferred: 0 };
  for (const project of configured) {
    const settings = ROW_SETTINGS(project), projectId = String(project.project_id);
    if (settings.businessDaysOnly && isWeekend(today)) continue;
    const slots = await pendingSlots({ projectIds: [projectId] });
    const due = planReminders(slots, settings, today).filter((p) => p.due);
    if (!due.length) continue;
    summary.projects++;
    const people = new Map((await signerCandidates(projectId)).map((p) => [p.authUserId, p]));
    const title = String(project.title ?? '').trim() || String(project.agreement ?? '').trim() || 'do projeto';
    // The atas' sender (person responsible for them), or whoever opened the oldest pending request.
    let sender: Awaited<ReturnType<typeof moduleSender>> | null = null;
    const getSender = async () => sender ??= await moduleSender(projectId, 'minutes_sender', (slots[0] as Slot).createdBy);
    const renewed = new Set<string>();
    for (const plan of due) {
      if (Date.now() > deadline) { summary.deferred++; continue; }
      const outcome = await remindOne({ plan: plan as PlannedReminder & { slots: Slot[] }, settings, projectId, title, today, trigger: o.trigger, people, getSender, renewed });
      summary[outcome]++;
    }
  }
  return summary;
}

async function remindOne(x: {
  plan: PlannedReminder & { slots: Slot[] }; settings: ReminderSettings; projectId: string; title: string; today: string; trigger: 'schedule' | 'manual';
  people: Map<string, Candidate>; getSender: () => Promise<Awaited<ReturnType<typeof moduleSender>>>; renewed: Set<string>
}): Promise<'sent' | 'failed' | 'skipped' | 'already'> {
  const { plan, settings, projectId } = x, requestIds = [...new Set(plan.slots.map((s) => s.requestId))], signerIds = plan.slots.map((s) => s.signerId);
  const [claim] = await sql`INSERT INTO signature_reminders(project_id,recipient_key,recipient_name,day,request_ids,signer_ids,status,trigger)
    VALUES(${projectId}::uuid,${plan.recipientKey},${plan.name},${x.today}::date,${requestIds}::uuid[],${signerIds}::uuid[],'sending',${x.trigger})
    ON CONFLICT(project_id,recipient_key,day) DO UPDATE SET status='sending',request_ids=EXCLUDED.request_ids,signer_ids=EXCLUDED.signer_ids,
      recipient_name=EXCLUDED.recipient_name,trigger=EXCLUDED.trigger,detail=NULL,channels='{}',updated_at=now()
    WHERE signature_reminders.status IN ('failed','skipped') OR (signature_reminders.status='sending' AND signature_reminders.updated_at<now()-interval '15 minutes')
    RETURNING id`;
  if (!claim) return 'already';
  const id = String(claim.id), contact = contactOf(plan, x.people);
  const finish = async (status: 'sent' | 'failed' | 'skipped', channels: string[], detail: string) => {
    await sql`UPDATE signature_reminders SET status=${status},channels=${channels},detail=${detail.slice(0, 500) || null},updated_at=now() WHERE id=${id}::uuid`;
    return status;
  };
  if (contact.problem) return finish('skipped', [], `${plan.name}: ${contact.problem}.`);

  // Links: the app's signing page for accounts; the individual link for externals, renewed when expired.
  const items: ReminderItem[] = [];
  for (const slot of plan.slots) {
    let link = signLink(slot.requestId);
    if (slot.guest) {
      if (!x.renewed.has(slot.requestId)) { await renewExpiredGuestInvitations(slot.requestId); x.renewed.add(slot.requestId); }
      const guest = await externalRecipient(slot.signerId);
      if (!guest?.link) continue;
      link = guest.link;
    }
    items.push({ label: slot.label, sentAt: slot.sentAt, signed: slot.signed, total: slot.total, link });
  }
  if (!items.length) return finish('skipped', [], `${plan.name}: links individuais indisponíveis.`);

  const sender = await x.getSender();
  const voice = sender.userId ? x.people.get(sender.userId) : undefined;
  const from = { name: voice?.name ?? 'Coordenação do projeto', role: voice?.roleLabel ?? '' };
  const lastOne = settings.maxReminders > 0 && plan.slots.every((s) => s.reminders + 1 >= settings.maxReminders);
  const text = { name: plan.name, project: x.title, items, guest: contact.guest, firstAccess: contact.firstAccess, from, intervalDays: settings.intervalDays, lastOne };
  const auditUser = sender.userId ?? plan.slots[0].createdBy;
  const channels: string[] = [], problems: string[] = [];

  if (contact.phone) {
    if (!sender.connection) problems.push(sender.designated ? 'WhatsApp do responsável pelas atas e o de quem abriu a solicitação desconectados' : 'WhatsApp de envio das atas desconectado');
    else if (sender.userId === plan.recipientKey) problems.push('é o próprio número que envia as atas');
    else {
      try {
        await sender.provider.sendText(sender.connection.instance, sender.connection.token, waNumber(contact.phone), reminderMessage(text));
        channels.push('whatsapp');
      } catch (error) {
        const e = error as { message?: string; providerStatus?: number; detail?: string };
        problems.push(`WhatsApp: ${String(e.message ?? 'falha no envio').slice(0, 160)}`);
        // Same trail as the other WhatsApp sends: lets Conectividade detect a dead session.
        await sql`INSERT INTO audit_logs(user_id,project_id,action,entity_type,entity_id,metadata) VALUES(${auditUser},${projectId}::uuid,'notify_failed','signature_request',${requestIds[0]},
          ${JSON.stringify({ reminder: id, to: masked(contact.phone), providerStatus: e.providerStatus ?? null, detail: e.detail ?? null, message: String(e.message ?? '').slice(0, 300) })}::jsonb)`.catch(() => {});
      }
    }
  } else problems.push('sem WhatsApp cadastrado');

  const mail = emailConfig();
  if (settings.sendEmail && contact.email && mail.ready) {
    try {
      await sendEmail({ from: mail.from, to: [contact.email], subject: reminderSubject(x.title, items), text: reminderMessage(text, true), html: toHtml(reminderMessage(text, true)) }, `minute-reminder/${id}`);
      channels.push('email');
    } catch (error) { problems.push(`E-mail: ${(error as Error).message.slice(0, 160)}`); }
  }

  if (!channels.length) return finish(problems.some((p) => /WhatsApp:|E-mail:|desconectado/.test(p)) ? 'failed' : 'skipped', [], `${plan.name}: ${problems.join('; ')}.`);
  await sql`INSERT INTO audit_logs(user_id,project_id,action,entity_type,entity_id,metadata)
    SELECT ${auditUser},${projectId}::uuid,'remind_signer','signature_request',rid::text,${JSON.stringify({ reminder: id, channels, to: contact.phone ? masked(contact.phone) : null, atas: items.length })}::jsonb
    FROM unnest(${requestIds}::uuid[]) AS rid`;
  return finish('sent', channels, problems.length ? `Enviado; ${problems.join('; ')}.` : '');
}
