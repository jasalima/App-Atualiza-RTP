// Rules of the recurring signature reminders of the atas, without I/O: shared by the server
// (sending) and the screens (options and preview), and covered by unit tests.

export type ReminderSettings = { enabled: boolean; intervalDays: number; maxReminders: number; businessDaysOnly: boolean; sendEmail: boolean };
export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = { enabled: false, intervalDays: 2, maxReminders: 0, businessDaysOnly: true, sendEmail: false };

/** Frequencies offered on the screen; any value from 1 to 30 days is accepted ("Outro"). */
export const INTERVAL_OPTIONS = [
  { days: 1, label: 'Todo dia (a partir de 1 dia após o envio)' },
  { days: 2, label: 'A cada 2 dias' },
  { days: 3, label: 'A cada 3 dias' },
  { days: 5, label: 'A cada 5 dias' },
  { days: 7, label: 'Semanal (a cada 7 dias)' },
  { days: 15, label: 'Quinzenal (a cada 15 dias)' }
] as const;
export const intervalLabel = (days: number) => days === 1 ? 'todo dia' : days === 7 ? 'semanalmente' : days === 15 ? 'quinzenalmente' : `a cada ${days} dias`;
/** Local hour of the daily run (vercel.json "schedules", America/Sao_Paulo). */
export const RUN_HOUR = 9;

/* Calendar days in São Paulo (YYYY-MM-DD) ------------------------------------------------------ */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
export const spDay = (at: Date | string) => DAY.format(new Date(at));
export function addDays(day: string, n: number) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());
export function nextBusinessDay(day: string) {
  let d = day;
  while (isWeekend(d)) d = addDays(d, 1);
  return d;
}
export const brDay = (day: string) => day.split('-').reverse().join('/');

/** A pending signature of one ata by one person. recipientKey groups the same person's atas. */
export type PendingSlot = {
  signerId: string; requestId: string; recipientKey: string; name: string; label: string;
  sentAt: string; lastReminderAt: string | null; reminders: number; muted: boolean; signed: number; total: number;
};

/**
 * Day on which this slot is due: the interval counts from the sending of the ata or from the last
 * reminder that listed it. null = no more reminders (paused, or the limit was reached).
 */
export function slotDueDay(slot: PendingSlot, s: ReminderSettings): string | null {
  if (slot.muted || (s.maxReminders > 0 && slot.reminders >= s.maxReminders)) return null;
  const due = addDays(spDay(slot.lastReminderAt ?? slot.sentAt), s.intervalDays);
  return s.businessDaysOnly ? nextBusinessDay(due) : due;
}

export type PlannedReminder = { recipientKey: string; name: string; slots: PendingSlot[]; dueDay: string; due: boolean; lastReminderAt: string | null };

/**
 * One reminder per person: sent when any of their atas is due, and it lists every ata still
 * pending for them (signed atas never reach here; paused or exhausted ones are left out).
 */
export function planReminders(slots: PendingSlot[], s: ReminderSettings, today: string): PlannedReminder[] {
  const groups = new Map<string, PendingSlot[]>();
  for (const slot of slots) if (slotDueDay(slot, s)) groups.set(slot.recipientKey, [...(groups.get(slot.recipientKey) ?? []), slot]);
  const open = !s.businessDaysOnly || !isWeekend(today);
  return [...groups.entries()].map(([recipientKey, list]) => {
    const ordered = [...list].sort((a, b) => a.sentAt.localeCompare(b.sentAt));
    const dueDay = ordered.map((x) => slotDueDay(x, s)!).sort()[0];
    const last = ordered.map((x) => x.lastReminderAt).filter((x): x is string => !!x).sort().at(-1) ?? null;
    return { recipientKey, name: ordered[0].name, slots: ordered, dueDay, due: s.enabled && open && dueDay <= today, lastReminderAt: last };
  }).sort((a, b) => a.dueDay.localeCompare(b.dueDay) || a.name.localeCompare(b.name, 'pt-BR'));
}

/* Message ---------------------------------------------------------------------------------------- */
export type ReminderItem = { label: string; sentAt: string; signed: number; total: number; link: string };
export type ReminderText = {
  name: string; project: string; items: ReminderItem[]; guest: boolean; firstAccess: boolean;
  from: { name: string; role: string }; intervalDays: number; lastOne: boolean;
};
const RULE = '━━━━━━━━━━━━━━━';

/** WhatsApp text (markdown) or plain text for the e-mail, naming each ata still pending. */
export function reminderMessage(o: ReminderText, plain = false) {
  const b = (s: string) => plain ? s : `*${s}*`, e = (emoji: string) => plain ? '' : `${emoji} `;
  const n = o.items.length, first = o.name.trim().split(/\s+/)[0] || o.name;
  const intro = n === 1 ? 'Ainda falta a sua assinatura eletrônica na ata abaixo' : `Ainda faltam as suas assinaturas eletrônicas nas ${n} atas abaixo`;
  const list = o.items.map((it, i) => [
    `${e('📄')}${b(`${i + 1}. ${it.label}`)}`,
    `      Enviada para assinatura em ${brDay(spDay(it.sentAt))} · ${it.signed} de ${it.total} assinaturas registradas`,
    `      ${e('👉')}${plain ? 'Assinar: ' : ''}${it.link}`
  ].join('\n'));
  const access = o.guest
    ? 'Cada ata tem o seu link individual: abra, confirme o seu CPF e o código enviado ao seu WhatsApp. Não é preciso criar conta. Não compartilhe o link nem o código.'
    : o.firstAccess ? 'Entre com o seu e-mail e a senha temporária enviada pela coordenação. No primeiro acesso você criará a sua senha definitiva.'
    : 'Entre com o seu e-mail e a sua senha do RTP Inteligente.';
  return [
    plain ? 'LEMBRETE DE ASSINATURA · RTP Inteligente' : '⏰ *LEMBRETE DE ASSINATURA* · RTP Inteligente',
    '',
    `Olá, ${first}! ${plain ? '' : '👋 '}Esta mensagem é automática.`,
    '',
    `${intro}, do projeto ${b(o.project)}:`,
    '',
    ...(plain ? [] : [RULE]),
    list.join('\n\n'),
    ...(plain ? [] : [RULE]),
    '',
    `${e('🔐')}${access}`,
    `${e('✅')}Assim que você assinar, a ata sai desta lista${n > 1 ? ' e as demais continuam no próximo lembrete' : ' e os lembretes param'}.`,
    o.lastOne ? `${e('⚠️')}Este é o último lembrete automático. Em caso de dúvida, procure a coordenação.` : `${e('🔁')}Enquanto houver pendência, você receberá este lembrete ${intervalLabel(o.intervalDays)}.`,
    '',
    'Atenciosamente,',
    b(o.from.name),
    o.from.role
  ].filter((line, i, all) => !(line === '' && all[i - 1] === '')).join('\n').trim();
}
export function reminderSubject(project: string, items: ReminderItem[]) {
  return items.length === 1 ? `Lembrete: ${items[0].label} aguarda a sua assinatura` : `Lembrete: ${items.length} atas aguardam a sua assinatura — ${project}`;
}
