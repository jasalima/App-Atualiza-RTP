import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, isWeekend, planReminders, reminderMessage, reminderSubject, slotDueDay, spDay, type PendingSlot, type ReminderSettings } from '../lib/minute-reminders-plan';

const m = vi.hoisted(() => ({ rows: vi.fn(), sendText: vi.fn(), sender: vi.fn(), renew: vi.fn(), guest: vi.fn() }));
vi.mock('../lib/db', () => {
  const sql = (s: TemplateStringsArray, ...v: unknown[]) => m.rows(s.join('?'), v);
  sql.transaction = async (q: unknown[]) => Promise.all(q);
  return { sql };
});
vi.mock('../lib/signatures', () => ({
  signLink: (id: string) => `https://app.example/assinar/${id}`,
  signerCandidates: async () => [
    { authUserId: 'u-ana', name: 'Ana Souza', phone: '63999990001', email: 'ana@uft.edu.br', roleLabel: 'Bolsista', pendingFirstAccess: false },
    { authUserId: 'u-coord', name: 'Jaasiel Lima', phone: '63999990000', email: 'coord@uft.edu.br', roleLabel: 'Coordenação geral', pendingFirstAccess: false }
  ]
}));
vi.mock('../lib/external-signatures', () => ({ renewExpiredGuestInvitations: m.renew, externalRecipient: m.guest }));
vi.mock('../lib/whatsapp-connections', () => ({ moduleSender: m.sender }));
import { runReminders } from '../lib/minute-reminders';

const S: ReminderSettings = { enabled: true, intervalDays: 2, maxReminders: 0, businessDaysOnly: false, sendEmail: false };
const slot = (o: Partial<PendingSlot> = {}): PendingSlot => ({
  signerId: 's1', requestId: 'r1', recipientKey: 'u-ana', name: 'Ana Souza', label: 'ATA Nº 18/2026 — Planejamento',
  sentAt: '2026-11-20T13:00:00.000Z', lastReminderAt: null, reminders: 0, muted: false, signed: 3, total: 5, ...o
});

describe('regras de prazo', () => {
  it('conta os dias pelo calendário de Brasília', () => {
    expect(spDay('2026-11-21T02:30:00Z')).toBe('2026-11-20'); // 23h30 em Brasília
    expect(addDays('2026-11-30', 2)).toBe('2026-12-02');
    expect(isWeekend('2026-11-28')).toBe(true);
  });
  it('o primeiro lembrete conta do envio; os seguintes, do último lembrete', () => {
    expect(slotDueDay(slot(), { ...S, intervalDays: 1 })).toBe('2026-11-21');
    expect(slotDueDay(slot({ lastReminderAt: '2026-11-24T12:00:00Z' }), { ...S, intervalDays: 7 })).toBe('2026-12-01');
  });
  it('em dias úteis, o que cairia no fim de semana vai para a segunda-feira', () => {
    expect(slotDueDay(slot({ sentAt: '2026-11-26T13:00:00Z' }), { ...S, businessDaysOnly: true })).toBe('2026-11-30');
  });
  it('para ao atingir o limite ou quando a ata está pausada', () => {
    expect(slotDueDay(slot({ reminders: 3 }), { ...S, maxReminders: 3 })).toBeNull();
    expect(slotDueDay(slot({ muted: true }), S)).toBeNull();
  });
  it('uma mensagem por pessoa, citando todas as atas pendentes dela', () => {
    const plan = planReminders([
      slot(), slot({ signerId: 's2', requestId: 'r2', label: 'ATA Nº 19/2026 — Campo', sentAt: '2026-11-23T13:00:00Z' }),
      slot({ signerId: 's3', requestId: 'r1', recipientKey: 'phone:5563988887777', name: 'Adrian da Silva' })
    ], S, '2026-11-22');
    expect(plan).toHaveLength(2);
    const ana = plan.find((p) => p.recipientKey === 'u-ana')!;
    expect(ana.due).toBe(true); // ATA 18 venceu em 22/11; a 19, ainda não, mas vai junto
    expect(ana.slots.map((x) => x.requestId)).toEqual(['r1', 'r2']);
  });
  it('não cobra no fim de semana quando configurado para dias úteis, nem com a cobrança desligada', () => {
    expect(planReminders([slot()], { ...S, businessDaysOnly: true }, '2026-11-28')[0].due).toBe(false);
    expect(planReminders([slot()], { ...S, enabled: false }, '2026-11-25')[0].due).toBe(false);
  });
});

describe('mensagem', () => {
  const base = { name: 'Ana Souza', project: 'Projeto Lagoa', guest: false, firstAccess: false, from: { name: 'Jaasiel Lima', role: 'Coordenação geral' }, intervalDays: 2, lastOne: false };
  const items = [
    { label: 'ATA Nº 18/2026 — Planejamento', sentAt: '2026-11-20T13:00:00Z', signed: 3, total: 5, link: 'https://app.example/assinar/r1' },
    { label: 'ATA Nº 19/2026 — Campo', sentAt: '2026-11-23T13:00:00Z', signed: 1, total: 4, link: 'https://app.example/assinar/r2' }
  ];
  it('lista cada ata com data de envio, andamento e link', () => {
    const text = reminderMessage({ ...base, items });
    expect(text).toContain('Ainda faltam as suas assinaturas eletrônicas nas 2 atas abaixo, do projeto *Projeto Lagoa*');
    expect(text).toContain('*1. ATA Nº 18/2026 — Planejamento*');
    expect(text).toContain('Enviada para assinatura em 20/11/2026 · 3 de 5 assinaturas registradas');
    expect(text).toContain('https://app.example/assinar/r2');
    expect(text).toContain('a cada 2 dias');
  });
  it('uma ata só, e-mail sem marcação, aviso de último lembrete', () => {
    const text = reminderMessage({ ...base, items: [items[0]], lastOne: true }, true);
    expect(text).toContain('Ainda falta a sua assinatura eletrônica na ata abaixo');
    expect(text).toContain('último lembrete automático');
    expect(text).not.toMatch(/\*|⏰/);
    expect(reminderSubject('Projeto Lagoa', [items[0]])).toBe('Lembrete: ATA Nº 18/2026 — Planejamento aguarda a sua assinatura');
    expect(reminderSubject('Projeto Lagoa', items)).toBe('Lembrete: 2 atas aguardam a sua assinatura — Projeto Lagoa');
  });
  it('convidado externo recebe a orientação do link individual', () => {
    expect(reminderMessage({ ...base, guest: true, items })).toContain('confirme o seu CPF e o código enviado ao seu WhatsApp');
  });
});

describe('envio diário', () => {
  type Row = Record<string, unknown>;
  let slots: Row[], claimed: boolean, updates: unknown[][];
  const settingsRow = { project_id: 'p1', enabled: true, interval_days: 2, max_reminders: 0, business_days_only: false, send_email: false, title: 'Projeto Lagoa', agreement: '' };
  const pending = (o: Row = {}): Row => ({ signer_id: 's1', auth_user_id: 'u-ana', name: 'Ana Souza', request_id: 'r1', project_id: 'p1', label: 'ATA Nº 18/2026 — Planejamento',
    sent_at: '2026-11-20T13:00:00Z', created_by: 'u-coord', guest_phone: null, guest: false, muted: false, last_at: null, reminders: 0, total: 5, signed: 3, guest_email: null, ...o });
  beforeEach(() => {
    slots = [pending()]; claimed = true; updates = [];
    m.rows.mockImplementation((q: string, v: unknown[]) => {
      if (q.includes('FROM minute_reminder_settings s JOIN projects')) return Promise.resolve([settingsRow]);
      if (q.includes('FROM signature_signers s')) return Promise.resolve(slots);
      if (q.includes('INSERT INTO signature_reminders')) return Promise.resolve(claimed ? [{ id: 'rem-1' }] : []);
      if (q.includes('UPDATE signature_reminders')) { updates.push(v); return Promise.resolve([]); }
      return Promise.resolve([]);
    });
    m.sendText.mockResolvedValue({ messageId: 'w1' });
    m.sender.mockResolvedValue({ userId: 'u-coord', designated: 'u-coord', connection: { instance: 'i', token: 't' }, provider: { sendText: m.sendText } });
  });
  afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const now = new Date('2026-11-22T12:00:00Z');

  it('envia pelo WhatsApp das atas e registra o envio', async () => {
    const r = await runReminders({ trigger: 'schedule', now });
    expect(r).toMatchObject({ sent: 1, failed: 0 });
    const [, , number, text] = m.sendText.mock.calls[0];
    expect(number).toBe('5563999990001');
    expect(text).toContain('https://app.example/assinar/r1');
    expect(updates.at(-1)).toEqual(['sent', ['whatsapp'], null, 'rem-1']);
  });
  it('quem já recebeu hoje não recebe de novo', async () => {
    claimed = false;
    expect(await runReminders({ trigger: 'manual', now })).toMatchObject({ already: 1, sent: 0 });
    expect(m.sendText).not.toHaveBeenCalled();
  });
  it('ata assinada sai da cobrança: sem pendências, nada é enviado', async () => {
    slots = [];
    expect(await runReminders({ trigger: 'schedule', now })).toMatchObject({ projects: 0, sent: 0 });
    expect(m.sendText).not.toHaveBeenCalled();
  });
  it('ainda não venceu: aguarda o intervalo', async () => {
    expect(await runReminders({ trigger: 'schedule', now: new Date('2026-11-21T12:00:00Z') })).toMatchObject({ sent: 0 });
  });
  it('WhatsApp desconectado: marca falha para nova tentativa', async () => {
    m.sender.mockResolvedValue({ userId: null, designated: 'u-coord', connection: null, provider: { sendText: m.sendText } });
    expect(await runReminders({ trigger: 'schedule', now })).toMatchObject({ failed: 1 });
    expect(updates.at(-1)?.[0]).toBe('failed');
  });
  it('externo recebe o link individual renovado', async () => {
    slots = [pending({ guest: true, guest_phone: '5563988887777', auth_user_id: 'external:x', name: 'Adrian da Silva' })];
    m.guest.mockResolvedValue({ phone: '5563988887777', link: 'https://app.example/assinar-externo/TOKEN' });
    await runReminders({ trigger: 'schedule', now });
    expect(m.renew).toHaveBeenCalledWith('r1');
    const [, , number, text] = m.sendText.mock.calls[0];
    expect(number).toBe('5563988887777');
    expect(text).toContain('https://app.example/assinar-externo/TOKEN');
  });
  it('envia também por e-mail quando ativado', async () => {
    m.rows.mockImplementation((q: string, v: unknown[]) => q.includes('FROM minute_reminder_settings s JOIN projects') ? Promise.resolve([{ ...settingsRow, send_email: true }])
      : q.includes('FROM signature_signers s') ? Promise.resolve(slots) : q.includes('INSERT INTO signature_reminders') ? Promise.resolve([{ id: 'rem-1' }])
      : (q.includes('UPDATE signature_reminders') && updates.push(v), Promise.resolve([])));
    vi.stubEnv('RESEND_API_KEY', 're_test'); vi.stubEnv('EMAIL_FROM', 'RTP <rtp@exemplo.org>');
    const fetchMock = vi.fn(async () => Response.json({ id: 'e1' }));
    vi.stubGlobal('fetch', fetchMock);
    await runReminders({ trigger: 'schedule', now });
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body).toMatchObject({ to: ['ana@uft.edu.br'], subject: 'Lembrete: ATA Nº 18/2026 — Planejamento aguarda a sua assinatura' });
    expect(updates.at(-1)).toEqual(['sent', ['whatsapp', 'email'], null, 'rem-1']);
  });
});
