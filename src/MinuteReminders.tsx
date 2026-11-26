import { useEffect, useMemo, useState } from 'react';
import { BellRing, Mail, MessageCircle, Pause, Play, Send } from 'lucide-react';
import { minuteReminders, type ReminderOverview, type ReminderSettingsData, type RequestReminders } from './api';
import { INTERVAL_OPTIONS, RUN_HOUR, brDay, intervalLabel } from '@/lib/minute-reminders-plan';
import { Drawer, Notice, Skeleton, Tag, errorText, useToast } from './ui';

type Form = Omit<ReminderSettingsData, 'saved' | 'updatedAt'>;
const pick = (s: ReminderSettingsData): Form => ({ enabled: s.enabled, intervalDays: s.intervalDays, maxReminders: s.maxReminders, businessDaysOnly: s.businessDaysOnly, sendEmail: s.sendEmail });
const LIMITS = [0, 3, 5, 10];
const when = (iso: string) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));
const dayLabel = (day: string, today: string) => day <= today ? 'Hoje' : brDay(day);
const STATUS: Record<ReminderOverview['history'][number]['status'], { tone: 'ok' | 'warn' | 'crit' | 'mute'; label: string }> = {
  sent: { tone: 'ok', label: 'Enviado' }, skipped: { tone: 'warn', label: 'Não enviado' }, failed: { tone: 'crit', label: 'Falhou' }, sending: { tone: 'mute', label: 'Enviando' }
};

/** Settings, queue and history of the recurring reminders of pending ata signatures (coordination). */
export function ReminderDrawer({ projectId, open, onClose }: { projectId: string; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [data, setData] = useState<ReminderOverview | null>(null), [error, setError] = useState(''), [form, setForm] = useState<Form | null>(null);
  const [custom, setCustom] = useState(false), [busy, setBusy] = useState<'' | 'save' | 'run'>('');
  const accept = (o: ReminderOverview) => { setData(o); setForm(pick(o.settings)); setCustom(!INTERVAL_OPTIONS.some((x) => x.days === o.settings.intervalDays)); };
  useEffect(() => {
    if (!open) return;
    let active = true; setError(''); setData(null);
    minuteReminders.overview(projectId).then((o) => { if (active) accept(o); }, (e) => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  }, [open, projectId]);
  const dirty = useMemo(() => !!data && !!form && JSON.stringify(pick(data.settings)) !== JSON.stringify(form), [data, form]);
  const set = (patch: Partial<Form>) => setForm((f) => f && { ...f, ...patch });

  async function save() {
    if (!form) return;
    setBusy('save');
    try { accept(await minuteReminders.save(projectId, form)); toast(form.enabled ? `Cobrança automática ativada: ${intervalLabel(form.intervalDays)}.` : 'Cobrança automática desativada.'); }
    catch (e) { toast(errorText(e), 'crit'); } finally { setBusy(''); }
  }
  async function runNow() {
    const due = data?.queue.filter((q) => q.due).length ?? 0;
    if (!confirm(`Enviar agora ${due === 1 ? 'a cobrança devida hoje' : `as ${due} cobranças devidas hoje`}? Quem já recebeu hoje não recebe de novo.`)) return;
    setBusy('run');
    try {
      const { summary, overview } = await minuteReminders.runNow(projectId); accept(overview);
      const parts = [summary.sent && `${summary.sent} enviada(s)`, summary.already && `${summary.already} já enviada(s) hoje`, summary.skipped && `${summary.skipped} sem contato`, summary.failed && `${summary.failed} com falha`, summary.deferred && `${summary.deferred} para a próxima execução`].filter(Boolean);
      toast(parts.length ? `Cobrança: ${parts.join(', ')}.` : 'Nenhuma cobrança devida hoje.', summary.failed ? 'crit' : undefined);
    } catch (e) { toast(errorText(e), 'crit'); } finally { setBusy(''); }
  }

  const due = data?.queue.filter((q) => q.due) ?? [];
  return <Drawer open={open} onClose={onClose} title="Cobrança automática de assinaturas" description="Lembretes recorrentes a quem ainda não assinou as atas. Cada pessoa recebe uma única mensagem com todas as atas que faltam; a ata assinada sai da lista e, sem pendências, os lembretes param.">
    {error ? <Notice tone="crit">{error}</Notice> : !data || !form ? <Skeleton /> : <div className="stack" style={{ gap: 18 }}>
      {!data.scheduler.ready && <Notice tone="warn" title="Agendamento diário inativo">Para os lembretes saírem sozinhos, cadastre a variável <b>CRON_SECRET</b> (tipo Secret, ao menos 16 caracteres) na Vercel e faça um redeploy. Enquanto isso, use “Enviar agora”.</Notice>}

      <section className="grid-form">
        <label className="delivery-confirm span-2"><input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} /><span><b>Cobrar automaticamente quem ainda não assinou</b><br /><small className="muted">Disparo diário às {RUN_HOUR}h (horário de Brasília), pelo WhatsApp que envia as atas.</small></span></label>
        <label className="field">Frequência
          <select value={custom ? 'custom' : String(form.intervalDays)} disabled={!form.enabled} onChange={(e) => { if (e.target.value === 'custom') setCustom(true); else { setCustom(false); set({ intervalDays: Number(e.target.value) }); } }}>
            {INTERVAL_OPTIONS.map((o) => <option key={o.days} value={o.days}>{o.label}</option>)}
            <option value="custom">Outro intervalo…</option>
          </select>
          <small>O 1º lembrete sai {form.intervalDays === 1 ? '1 dia' : `${form.intervalDays} dias`} após o envio da ata para assinatura; os seguintes, {intervalLabel(form.intervalDays)}.</small>
        </label>
        {custom ? <label className="field">A cada quantos dias<input type="number" min={1} max={30} value={form.intervalDays} disabled={!form.enabled} onChange={(e) => set({ intervalDays: Math.min(30, Math.max(1, Math.round(Number(e.target.value) || 1))) })} /><small>De 1 a 30 dias.</small></label>
          : <label className="field">Limite por ata
            <select value={form.maxReminders} disabled={!form.enabled} onChange={(e) => set({ maxReminders: Number(e.target.value) })}>
              {[...new Set([...LIMITS, form.maxReminders])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n === 0 ? 'Até a assinatura (sem limite)' : `No máximo ${n} lembretes`}</option>)}
            </select><small>O último lembrete avisa que é o último.</small></label>}
        {custom && <label className="field span-2">Limite por ata
          <select value={form.maxReminders} disabled={!form.enabled} onChange={(e) => set({ maxReminders: Number(e.target.value) })}>
            {[...new Set([...LIMITS, form.maxReminders])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n === 0 ? 'Até a assinatura (sem limite)' : `No máximo ${n} lembretes`}</option>)}
          </select></label>}
        <label className="delivery-confirm span-2"><input type="checkbox" checked={form.businessDaysOnly} disabled={!form.enabled} onChange={(e) => set({ businessDaysOnly: e.target.checked })} /><span>Somente em dias úteis <small className="muted">(o lembrete que cairia no sábado ou no domingo sai na segunda-feira)</small></span></label>
        <label className="delivery-confirm span-2"><input type="checkbox" checked={form.sendEmail} disabled={!form.enabled || !data.email.ready} onChange={(e) => set({ sendEmail: e.target.checked })} /><span>Enviar também por e-mail, para quem tem e-mail cadastrado {data.email.ready ? <small className="muted">(remetente {data.email.from})</small> : <small className="muted">(e-mail não configurado no servidor)</small>}</span></label>
        <div className="form-foot span-2">
          {dirty && <span className="dirty" style={{ alignSelf: 'center' }}>Alterações não salvas</span>}
          <button className="btn btn-primary" disabled={!dirty || !!busy} onClick={() => void save()}>{busy === 'save' ? 'Salvando…' : 'Salvar configuração'}</button>
        </div>
      </section>

      <section>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
          <h3 style={{ fontSize: 17 }}>Próximas cobranças</h3>
          {data.settings.enabled && <button className="btn btn-sm" disabled={!due.length || dirty || !!busy} title={dirty ? 'Salve a configuração antes' : due.length ? undefined : 'Nenhuma cobrança devida hoje'} onClick={() => void runNow()}><Send />{busy === 'run' ? 'Enviando…' : `Enviar agora${due.length ? ` (${due.length})` : ''}`}</button>}
        </div>
        {!data.settings.enabled ? <p className="muted">A cobrança automática está desativada neste projeto.</p>
          : !data.queue.length ? <p className="muted">Nenhuma assinatura de ata pendente para cobrar.</p>
          : <div className="table-wrap"><table className="ledger ledger-tight">
            <thead><tr><th>Destinatário</th><th>Atas pendentes</th><th>Próximo lembrete</th></tr></thead>
            <tbody>{data.queue.map((q) => <tr key={`${q.name}-${q.atas[0]?.requestId}`}>
              <td><b>{q.name}</b>{q.external && <small className="muted"> · externo</small>}
                <small className="muted" style={{ display: 'flex', gap: 8, marginTop: 2 }}>{q.hasPhone && <span title="WhatsApp"><MessageCircle size={13} /> WhatsApp</span>}{data.settings.sendEmail && q.hasEmail && <span title="E-mail"><Mail size={13} /> e-mail</span>}</small>
                {q.problem && <Tag tone="warn">{q.problem}</Tag>}</td>
              <td>{q.atas.map((a) => <div key={a.requestId} style={{ fontSize: 13.5 }}>{a.label}<small className="muted"> · {a.reminders ? `${a.reminders} lembrete(s)` : 'nenhum lembrete ainda'}</small></div>)}</td>
              <td className="num"><Tag tone={q.due ? 'warn' : 'info'}>{dayLabel(q.dueDay, data.today)}</Tag>{q.lastReminderAt && <small className="muted" style={{ display: 'block' }}>último: {when(q.lastReminderAt)}</small>}</td>
            </tr>)}</tbody>
          </table></div>}
        {data.settings.enabled && data.stopped.length > 0 && <p className="muted" style={{ fontSize: 13, marginTop: 8 }}>Sem cobrança: {data.stopped.map((s) => `${s.name} (${s.label}: ${s.reason})`).join('; ')}.</p>}
      </section>

      <section>
        <h3 style={{ fontSize: 17, marginBottom: 8 }}>Histórico</h3>
        {!data.history.length ? <p className="muted">Nenhum lembrete enviado ainda.</p> : <div className="table-wrap"><table className="ledger ledger-tight">
          <thead><tr><th>Quando</th><th>Destinatário</th><th>Resultado</th></tr></thead>
          <tbody>{data.history.map((h, i) => <tr key={`${h.at}-${i}`}>
            <td className="num">{when(h.at)}<small className="muted" style={{ display: 'block' }}>{h.trigger === 'manual' ? 'envio manual' : 'automático'}</small></td>
            <td><b>{h.name}</b><small className="muted" style={{ display: 'block' }}>{h.atas} ata(s){h.channels.length ? ` · ${h.channels.map((c) => c === 'whatsapp' ? 'WhatsApp' : 'e-mail').join(' e ')}` : ''}</small></td>
            <td><Tag tone={STATUS[h.status].tone}>{STATUS[h.status].label}</Tag>{h.detail && <small className="muted" style={{ display: 'block' }}>{h.detail}</small>}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>
    </div>}
  </Drawer>;
}

/** Reminder state of one ata, refreshed whenever a signature is recorded. */
export function useRequestReminders(requestId: string, enabled: boolean, version: number) {
  const [data, setData] = useState<RequestReminders | null>(null);
  useEffect(() => {
    if (!enabled) { setData(null); return; }
    let active = true;
    minuteReminders.ofRequest(requestId).then((r) => { if (active) setData(r); }, () => { if (active) setData(null); });
    return () => { active = false; };
  }, [requestId, enabled, version]);
  return [data, setData] as const;
}

/** Line of the signature panel: automatic reminders of this ata, with a pause switch. */
export function ReminderBar({ requestId, data, onChange }: { requestId: string; data: RequestReminders; onChange: (r: RequestReminders) => void }) {
  const toast = useToast(), [busy, setBusy] = useState(false);
  async function toggle() {
    setBusy(true);
    try { const r = await minuteReminders.mute(requestId, !data.muted); onChange(r); toast(r.muted ? 'Cobrança automática pausada nesta ata.' : 'Cobrança automática retomada nesta ata.'); }
    catch (e) { toast(errorText(e), 'crit'); } finally { setBusy(false); }
  }
  if (!data.enabled) return <p className="muted" style={{ fontSize: 13 }}><BellRing size={13} style={{ verticalAlign: '-2px' }} /> Cobrança automática desativada. Ative em Atas de Reunião › Cobrança automática.</p>;
  return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', fontSize: 13.5 }}>
    <span><BellRing size={14} style={{ verticalAlign: '-2px', marginRight: 4 }} />{data.muted ? <b>Cobrança pausada nesta ata</b> : <>Cobrança automática <b>{intervalLabel(data.intervalDays)}</b>{data.maxReminders ? `, até ${data.maxReminders} lembretes` : ', até a assinatura'}</>}</span>
    <button className="btn btn-sm btn-quiet" disabled={busy} onClick={() => void toggle()}>{data.muted ? <><Play />Retomar</> : <><Pause />Pausar nesta ata</>}</button>
  </div>;
}
/** Under a pending signer's name: reminders sent and the next one. */
export function reminderNote(data: RequestReminders | null, signerId: string) {
  const s = data?.signers[signerId];
  if (!data?.enabled || !s) return null;
  const sent = s.reminders ? `${s.reminders} lembrete(s)` : 'nenhum lembrete ainda';
  return `${sent}${data.muted ? ' · cobrança pausada' : s.nextDay ? ` · próximo em ${brDay(s.nextDay)}` : ' · limite atingido'}`;
}
/** Coordination, or the account responsible for sending the atas of this project ("Envio das atas pelo WhatsApp"). */
export const canAdjustReminders = (canManage: boolean, user: { modules?: Array<{ module: string; projectId: string }> }, projectId?: string | null) =>
  canManage || !!user.modules?.some((m) => m.module === 'minutes_sender' && m.projectId === projectId);
