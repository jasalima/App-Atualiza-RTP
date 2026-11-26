'use client';

import { neon } from './neon';
import { requestJson } from './request-json';
import { viaApp } from '@/lib/neon-proxy';
import type { MinuteDraft, MinuteListItem, MinuteView, ParticipantCandidate, DocumentVerification, FileVerification } from './types';
import type { Execution, ImportResult, ManagedUser, PlanItem, Project, Report, ReportContent, Role, Scholar, ScholarOverview, TravelReport, TravelPhoto, ProjectDocument, DocumentDetail, DeliveryStatus, MySignature, SignatureRequest, SignerCandidate, SigningView, VerifyResult, User, Validation, WorkPlan } from './types';

const db = neon as any;

// A single-row read that comes back empty without an error (e.g. an interrupted
// request) must not reach the screen as a blank record.
function unwrapRow<T>(result: { data: T | null; error?: { message: string } | null }, what: string): T {
  const row = unwrap(result);
  if (!row) throw new Error(`Não foi possível carregar ${what}. Recarregue a página.`);
  return row;
}

function unwrap<T>({ data, error }: { data: T; error?: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data;
}

/**
 * Sends a file to the private bucket with a signed upload URL. Straight to the storage first; when
 * the network cannot reach it (e.g. its DNS fails to resolve *.neon.tech), the same signed request
 * goes once more through the app's own domain (lib/neon-proxy). A refusal by the storage is not retried.
 */
export function putToStorage(url: string, body: Blob, contentType: string, onProgress?: (fraction: number) => void) {
  const attempt = (target: string) => new Promise<'ok' | 'network'>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', target); xhr.setRequestHeader('Content-Type', contentType);
    if (onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve('ok') : reject(new Error('O armazenamento recusou o arquivo. Tente novamente.')));
    xhr.onerror = () => resolve('network');
    xhr.send(body);
  });
  return attempt(url).then(async (first) => {
    const proxied = viaApp(url);
    if (first === 'ok') return;
    if (proxied === url || await attempt(proxied) !== 'ok') throw new Error('Falha de conexão durante o envio do arquivo. Confira a internet e tente novamente.');
  });
}

// Route Handlers: transactional, document and file operations that need server credentials.
export async function route<T>(path: string, options: RequestInit = {}): Promise<T> {
  return requestJson<T>(path, options);
}

/** Without a filename, the one the server names in Content-Disposition is kept. */
export async function download(path: string, filename?: string) {
  const response = await fetch(`/api${path}`, { credentials: 'include' });
  if (!response.ok) throw new Error('Não foi possível gerar o arquivo. Tente novamente.');
  filename ||= /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? 'arquivo';
  const url = URL.createObjectURL(await response.blob()), link = document.createElement('a');
  link.href = url; link.download = filename; link.click(); URL.revokeObjectURL(url);
}

const projectColumns = (x: Record<string, any>) => ({
  title: x.title, executing_institution: x.executingInstitution, support_foundation: x.supportFoundation,
  coordinator: x.coordinator, starts_on: x.startsOn, ends_on: x.endsOn, description: x.description ?? '',
  general_objective: x.generalObjective ?? '', city: x.city, status: x.status ?? 'active', agreement: x.agreement ?? ''
});
const oneLine = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const scholarColumns = (x: Record<string, any>) => ({
  ...(x.phone !== undefined ? { phone: x.phone } : {}), ...(x.email !== undefined ? { email: x.email } : {}), ...(x.cpf !== undefined ? { cpf: String(x.cpf).replace(/\D/g, '') } : {}),
  ...(x.affiliation === 'UFT' || x.affiliation === 'Externo' ? { affiliation: x.affiliation } : {}),
  // Pasted from spreadsheets these come with tabs and line breaks that garble the PDF forms.
  full_name: x.fullName === undefined ? undefined : oneLine(x.fullName), role_area: oneLine(x.roleArea), scholarship_type: oneLine(x.scholarshipType),
  starts_on: x.startsOn, ends_on: x.endsOn, status: x.status ?? 'active', notes: x.notes ?? ''
});

export const projects = {
  list: (): Promise<Project[]> => route<Project[]>('/projects', { cache: 'no-store' }),
  create: async (x: Record<string, any>): Promise<Project> => unwrap(await db.from('projects').insert(projectColumns(x)).select().single()),
  update: async (id: string, x: Record<string, any>): Promise<Project> => unwrap(await db.from('projects').update(projectColumns(x)).eq('id', id).select().single())
};

function overview(x: any): ScholarOverview {
  const plan = (x.work_plans ?? []).filter((p: any) => p.status !== 'replaced').sort((a: any, b: any) => b.version - a.version)[0] ?? null;
  const reports = (x.reports ?? []).filter((r: any) => !r.deleted_at).sort((a: any, b: any) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
  const executions = (x.execution_records ?? []).filter((e: any) => !e.deleted_at).length;
  const { work_plans, execution_records, reports: _r, ...scholar } = x;
  return { ...scholar, plan, executions, reports, latest: reports[0] ?? null };
}

export const scholars = {
  list: async (projectId: string): Promise<ScholarOverview[]> =>
    unwrap<any[]>(await db.from('scholars')
      .select('*, work_plans(id,status,version,confirmed_at), execution_records(id,deleted_at), reports(id,number,status,period_start,period_end,issued_on,updated_at,deleted_at)')
      .eq('project_id', projectId).is('deleted_at', null).order('full_name')).map(overview),
  create: async (projectId: string, x: Record<string, any>): Promise<Scholar> =>
    unwrap(await db.from('scholars').insert({ ...scholarColumns(x), project_id: projectId }).select().single()),
  update: async (id: string, x: Record<string, any>): Promise<Scholar> =>
    unwrap(await db.from('scholars').update(scholarColumns(x)).eq('id', id).select().single()),
  detail: async (id: string) => {
    const [scholar, plans, items, executions, reports] = await Promise.all([
      db.from('scholars').select('*').eq('id', id).single(),
      db.from('work_plans').select('id,document_id,version,status,functional_identity,confirmed_at,created_at,documents(original_name)').eq('scholar_id', id).order('version', { ascending: false }),
      db.from('plan_items').select('*, work_plans!inner(status)').eq('scholar_id', id).neq('work_plans.status', 'replaced').order('sort_order'),
      db.from('execution_records').select('*, evidence(id, description, documents(id,original_name,storage_key))').eq('scholar_id', id).is('deleted_at', null).order('period_start', { ascending: false }),
      db.from('reports').select('*').eq('scholar_id', id).is('deleted_at', null).order('period_start', { ascending: false })
    ]);
    const planRows = unwrap<WorkPlan[]>(plans);
    return {
      scholar: unwrapRow<Scholar>(scholar, 'o bolsista'),
      plan: planRows.find((p) => p.status !== 'replaced') ?? null,
      planHistory: planRows,
      planItems: unwrap<PlanItem[]>(items),
      executions: unwrap<Execution[]>(executions),
      reports: unwrap<Report[]>(reports)
    };
  }
};

export const plans = {
  import: (form: FormData) => route<ImportResult[]>('/plans/import', { method: 'POST', body: form }),
  updateItem: async (id: string, x: Partial<PlanItem>) =>
    unwrap(await db.from('plan_items').update({ item_type: x.item_type, title: x.title, description: x.description ?? '', starts_on: x.starts_on || null, ends_on: x.ends_on || null, scheduled_months: x.scheduled_months ?? [] }).eq('id', id)),
  addItem: async (planId: string, scholar: Scholar, sortOrder: number): Promise<PlanItem> =>
    unwrap(await db.from('plan_items').insert({ work_plan_id: planId, project_id: scholar.project_id, scholar_id: scholar.id, item_type: 'activity', title: 'Nova atividade', source_reference: { manual: true }, sort_order: sortOrder }).select().single()),
  removeItem: async (id: string) => unwrap(await db.from('plan_items').delete().eq('id', id)),
  confirm: async (id: string, userId: string, functionalIdentity: string) =>
    unwrap(await db.from('work_plans').update({ status: 'confirmed', confirmed_at: new Date().toISOString(), confirmed_by: userId, functional_identity: functionalIdentity }).eq('id', id))
};

const executionColumns = (x: Record<string, any>) => ({
  plan_item_id: x.planItemId || null, period_start: x.periodStart, period_end: x.periodEnd,
  planned_activity: x.plannedActivity ?? '', executed_activity: x.executedActivity ?? '',
  execution_start: x.executionStart || null, execution_end: x.executionEnd || null, product: x.product ?? '',
  result: x.result ?? '', status: x.status, difficulties: x.difficulties ?? '', actions_taken: x.actionsTaken ?? '', notes: x.notes ?? ''
});

export const executions = {
  create: async (projectId: string, scholarId: string, x: Record<string, any>): Promise<Execution> =>
    unwrap(await db.from('execution_records').insert({ ...executionColumns(x), project_id: projectId, scholar_id: scholarId }).select().single()),
  update: async (id: string, x: Record<string, any>): Promise<Execution> =>
    unwrap(await db.from('execution_records').update(executionColumns(x)).eq('id', id).select().single()),
  remove: async (id: string) => unwrap(await db.from('execution_records').update({ deleted_at: new Date().toISOString() }).eq('id', id)),
  // The file goes straight to the private bucket through a five-minute signed URL;
  // only its key and SHA-256 are written to the database.
  attach: async (projectId: string, scholarId: string, executionId: string, file: File, description: string) => {
    const signed = await route<{ key: string; url: string }>('/storage/sign', { method: 'POST', body: JSON.stringify({ projectId, fileName: file.name, contentType: file.type || 'application/octet-stream' }) });
    await putToStorage(signed.url, file, file.type || 'application/octet-stream');
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))).map((b) => b.toString(16).padStart(2, '0')).join('');
    const doc = unwrap<{ id: string }>(await db.from('documents').insert({ project_id: projectId, scholar_id: scholarId, kind: 'evidence', original_name: file.name, mime_type: file.type || 'application/octet-stream', size_bytes: file.size, storage_key: signed.key, sha256: hash, extraction_status: 'not_applicable' }).select('id').single());
    return unwrap(await db.from('evidence').insert({ execution_id: executionId, document_id: doc.id, description }).select().single());
  },
  openEvidence: async (projectId: string, key: string) => {
    const { url } = await route<{ url: string }>('/storage/sign', { method: 'POST', body: JSON.stringify({ projectId, operation: 'download', key }) });
    window.open(url, '_blank', 'noopener');
  }
};

export const reports = {
  list: async (projectId: string): Promise<Report[]> =>
    unwrap<any[]>(await db.from('reports').select('*, scholars(full_name)').eq('project_id', projectId).is('deleted_at', null).order('created_at', { ascending: false }))
      .map((x) => ({ ...x, scholar_name: x.scholars?.full_name })),
  get: async (id: string): Promise<Report> => {
    const [report, versions, validations] = await Promise.all([
      db.from('reports').select('*, scholars(full_name)').eq('id', id).single(),
      db.from('report_versions').select('version,content,change_summary,created_at').eq('report_id', id).order('version', { ascending: false }),
      db.from('validations').select('*').eq('report_id', id).order('created_at', { ascending: true })
    ]);
    const row: any = unwrapRow(report, 'o relatório'), all: any[] = unwrap(versions), current = all.find((v) => v.version === row.current_version) ?? all[0];
    return { ...row, scholar_name: row.scholars?.full_name, content: current?.content, versions: all, validations: unwrap<Validation[]>(validations) };
  },
  generate: (body: Record<string, string>) => route<Report>('/reports/generate', { method: 'POST', body: JSON.stringify(body) }),
  save: (id: string, content: ReportContent, changeSummary: string) => route<{ version: number }>(`/reports/${id}`, { method: 'PUT', body: JSON.stringify({ content, changeSummary }) }),
  regenerate: (id: string, section: keyof ReportContent['sections']) => route<{ version: number; content: ReportContent }>(`/reports/${id}/regenerate`, { method: 'POST', body: JSON.stringify({ section }) }),
  submit: async (id: string) => unwrap(await db.from('reports').update({ status: 'pending_review' }).eq('id', id)),
  approve: (id: string) => route(`/reports/${id}/approve`, { method: 'POST' }),
  reopen: (id: string, reason: string) => route(`/reports/${id}/reopen`, { method: 'POST', body: JSON.stringify({ reason }) }),
  remove: (id: string, reason: string, cancelSignatures = false) => route(`/reports/${id}`, { method: 'DELETE', body: JSON.stringify({ reason, cancelSignatures }) }),
  usedNumbers: async (projectId: string): Promise<string[]> =>
    unwrap<Array<{ number: string }>>(await db.from('reports').select('number').eq('project_id', projectId)).map((r) => r.number),
  resolve: (id: string, validationId: string, note: string) => route<Validation>(`/reports/${id}/validations`, { method: 'PATCH', body: JSON.stringify({ validationId, note }) })
};

// Project document library. Files go straight to the private bucket through a
// five-minute signed URL (no 4.5 MB function limit); the server then checks the
// stored object and registers it with its SHA-256.
export type DocumentMeta = { title: string; category: string; description: string; scholarId: string | null; validUntil: string | null };
export const documents = {
  list: (projectId: string) => route<ProjectDocument[]>(`/documents?projectId=${projectId}`),
  deliveries: (projectId: string) => route<DeliveryStatus[]>(`/documents/deliveries?projectId=${projectId}`),
  detail: (projectId: string, id: string) => route<DocumentDetail>(`/documents/${id}?projectId=${projectId}`),
  update: (projectId: string, id: string, meta: DocumentMeta) => route<ProjectDocument>(`/documents/${id}?projectId=${projectId}`, { method: 'PATCH', body: JSON.stringify(meta) }),
  remove: (projectId: string, id: string, reason: string) => route(`/documents/${id}?projectId=${projectId}`, { method: 'DELETE', body: JSON.stringify({ reason }) }),
  open: async (projectId: string, id: string, mode: 'view' | 'download') => {
    // The tab is opened before awaiting so popup blockers accept it.
    const tab = mode === 'view' ? window.open('about:blank', '_blank') : null;
    try {
      const { url } = await route<{ url: string }>(`/documents/${id}/download?projectId=${projectId}&mode=${mode}`);
      if (tab) tab.location.href = url; else window.location.assign(url);
    } catch (e) { tab?.close(); throw e; }
  },
  upload: async (projectId: string, file: File, meta: DocumentMeta, replacesId: string | null, onProgress: (fraction: number) => void) => {
    const contentType = file.type || 'application/octet-stream';
    const signed = await route<{ key: string; url: string }>('/storage/sign', { method: 'POST', body: JSON.stringify({ projectId, fileName: file.name, contentType }) });
    await putToStorage(signed.url, file, contentType, onProgress);
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))).map((b) => b.toString(16).padStart(2, '0')).join('');
    return route<ProjectDocument>('/documents', { method: 'POST', body: JSON.stringify({ ...meta, projectId, key: signed.key, originalName: file.name, mimeType: contentType, size: file.size, sha256, replacesId }) });
  }
};

export type FaptoEmailSettings = { recipients: string[]; cc: string[]; subject: string; body: string; saved: boolean; provider: { ready: boolean; from: string }; placeholders: Record<string, string> };
export type FaptoEmailPreview = { preview: true; to: string[]; cc: string[]; from: string; ready: boolean; subject: string; body: string; lastSentAt: string | null; files: string[]; missingOs?: string[] };
// Signed Formulário 26 reports e-mailed to the FAPTO analyst (Resend), with the project's message model.
export const faptoEmail = {
  settings: (projectId: string) => route<FaptoEmailSettings>(`/email/settings?projectId=${projectId}`),
  save: (projectId: string, body: { recipients: string[]; cc: string[]; subject: string; body: string }) => route<FaptoEmailSettings>('/email/settings', { method: 'PUT', body: JSON.stringify({ projectId, ...body }) }),
  preview: (projectId: string, reportIds: string[]) => route<FaptoEmailPreview>('/email/travel', { method: 'POST', body: JSON.stringify({ projectId, reportIds, preview: true }) }),
  send: (projectId: string, reportIds: string[], subject: string, body: string) => route<{ sent: true; to: string[] }>('/email/travel', { method: 'POST', body: JSON.stringify({ projectId, reportIds, subject, body }) })
};
// Filled Formulário 26 reports (prestação de contas de diárias e passagens).
export const travelReports = {
  list: (projectId: string) => route<TravelReport[]>(`/travel/reports?projectId=${projectId}`),
  start: (projectId: string, scholarId: string, osNumber: string) => route<TravelReport>('/travel/reports', { method: 'POST', body: JSON.stringify({ projectId, scholarId, osNumber }) }),
  // Nº OS FAPTO apart from the form: it is not in the signed document.
  setOs: (projectId: string, id: string, osNumber: string) => route<TravelReport>(`/travel/reports/${id}?projectId=${projectId}`, { method: 'PATCH', body: JSON.stringify({ osNumber }) }),
  get: (projectId: string, id: string) => route<TravelReport>(`/travel/reports/${id}?projectId=${projectId}`),
  save: (projectId: string, id: string, body: Omit<TravelReport, 'id' | 'projectId' | 'scholarId' | 'scholarName' | 'osNumber' | 'createdAt' | 'updatedAt' | 'beneficiary'>) =>
    route<TravelReport>(`/travel/reports/${id}?projectId=${projectId}`, { method: 'PUT', body: JSON.stringify(body) }),
  remove: (projectId: string, id: string, opts: { cancelSignatures?: boolean; reason?: string } = {}) => route(`/travel/reports/${id}?projectId=${projectId}`, { method: 'DELETE', body: JSON.stringify(opts) }),
  // Named by the server: PCDP_<beneficiary>_<trip start>[_assinado].
  export: (projectId: string, id: string, format: 'pdf' | 'docx') => download(`/travel/reports/${id}/export?projectId=${projectId}&format=${format}`)
};

export const settings = {
  status: () => route<{ database: boolean; auth: boolean; dataApi: boolean; storage: boolean; bucket: string; ai: { provider: string; model: string | null; configured: boolean } }>('/settings/status')
};

export const users = {
  me: () => route<User>('/users/me'),
  list: () => route<ManagedUser[]>('/users'),
  create: (body: { name: string; email: string; role: Exclude<Role, 'admin'>; projectId: string; scholarId?: string | null }) =>
    route<{ userId: string; temporaryPassword: string; whatsappProvisioned: boolean }>('/users', { method: 'POST', body: JSON.stringify(body) }),
  setAccess: (id: string, body: { projectId: string; modules: string[]; scholarId: string | null }) =>
    route<{ saved: boolean; reboundSignatures: number }>(`/users/${encodeURIComponent(id)}/access`, { method: 'PUT', body: JSON.stringify(body) }),
  setStatus: (id: string, action: 'revoke' | 'restore') =>
    route<{ success: boolean }>(`/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ action }) }),
  resetPassword: (id: string) =>
    route<{ email: string; temporaryPassword: string; sessionsRevoked: boolean }>(`/users/${encodeURIComponent(id)}/password`, { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    route<{ success: boolean }>('/users/password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) })
};

// Electronic signatures: requests opened by the team, signed in order through a link.
export type PhotoAction = { action: 'caption'; key: string; caption: string } | { action: 'remove'; key: string } | { action: 'move'; key: string; offset: -1 | 1 };
export const signatures = {
  mine: () => route<MySignature[]>('/signatures?mine=1'),
  forSource: (projectId: string, kind: 'travel' | 'rtp', sourceId: string) => route<SignatureRequest[]>(`/signatures?projectId=${projectId}&kind=${kind}&sourceId=${sourceId}`),
  candidates: (projectId: string) => route<SignerCandidate[]>(`/signatures/candidates?projectId=${projectId}`),
  create: (body: { projectId: string; kind: 'travel' | 'rtp'; sourceId: string; signers: string[]; send?: boolean }) => route<{ id: string; link: string; delivery: { sent: boolean; to?: string; reason?: string } | null }>('/signatures', { method: 'POST', body: JSON.stringify(body) }),
  get: (id: string) => route<SigningView>(`/signatures/${id}`),
  saveDocument: (id: string, body: unknown) => route<unknown>(`/signatures/${id}/document`, { method: 'PUT', body: JSON.stringify(body) }),
  sign: (id: string, cpf: string, documentHash: string, consentVersion: string) => route<{ completed: boolean; verificationCode: string | null; signatureHash: string }>(`/signatures/${id}/sign`, { method: 'POST', body: JSON.stringify({ cpf, accept: true, documentHash, consentVersion }) }),
  reject: (id: string, reason: string) => route<{ rejected: boolean; returnedTo: string | null; delivery: { sent: boolean; to?: string; reason?: string } | null }>(`/signatures/${id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) }),
  cancel: (id: string, reason: string) => route(`/signatures/${id}`, { method: 'DELETE', body: JSON.stringify({ reason }) }),
  notify: (id: string, phone?: string, signerId?: string) => route<{ sent: boolean; to: string }>(`/signatures/${id}/notify`, { method: 'POST', body: JSON.stringify({ ...(phone ? { phone } : {}), ...(signerId ? { signerId } : {}) }) }),
  fileUrl: (id: string, format: 'pdf' | 'docx') => `/api/signatures/${id}/file?format=${format}`,
  verify: (code: string) => route<VerifyResult>(`/signatures/verify/${encodeURIComponent(code)}`)
};

/** Shrinks an image to at most 1600 px and re-encodes it as JPEG (what Word and PDF embed). */
export async function toJpeg(file: File): Promise<{ blob: Blob; width: number; height: number }> {
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error(`Não foi possível ler “${file.name}”. Use fotos JPG, PNG ou WEBP.`); }
  const k = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height)), width = Math.round(bitmap.width * k), height = Math.round(bitmap.height * k);
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height); ctx.drawImage(bitmap, 0, 0, width, height); bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error(`Não foi possível converter “${file.name}”.`);
  return { blob, width, height };
}
/** Photo operations against either endpoint (team editor or signing link). */
export const photos = {
  list: (endpoint: string) => route<{ photos: TravelPhoto[] }>(endpoint),
  change: (endpoint: string, body: PhotoAction) => route<{ photos: TravelPhoto[] }>(endpoint, { method: 'POST', body: JSON.stringify(body) }),
  add: async (endpoint: string, file: File, caption: string) => {
    const { blob, width, height } = await toJpeg(file);
    const ticket = await route<{ key: string; url: string }>(endpoint, { method: 'POST', body: JSON.stringify({ action: 'upload', size: blob.size }) });
    await putToStorage(ticket.url, blob, 'image/jpeg').catch(() => { throw new Error('A foto não pôde ser enviada ao armazenamento. Tente novamente.'); });
    return route<{ photos: TravelPhoto[] }>(endpoint, { method: 'POST', body: JSON.stringify({ action: 'register', key: ticket.key, name: file.name.slice(0, 160), caption, width, height, size: blob.size }) });
  }
};

// Atas de reunião: editor, issued versions and simultaneous signatures (server routes only).
export const minutes = {
  list: (projectId: string) => route<MinuteListItem[]>(`/minutes?projectId=${projectId}`),
  create: (projectId: string) => route<{ id: string; number: string }>('/minutes', { method: 'POST', body: JSON.stringify({ projectId }) }),
  get: (id: string) => route<MinuteView>(`/minutes/${id}`),
  save: (id: string, draft: MinuteDraft) => route<{ saved: boolean; savedAt: string; number: string }>(`/minutes/${id}`, { method: 'PUT', body: JSON.stringify(draft) }),
  participants: (projectId: string) => route<ParticipantCandidate[]>(`/minutes/participants?projectId=${projectId}`),
  finalize: (id: string) => route<{ version: number; publicCode: string }>(`/minutes/${id}/finalize`, { method: 'POST' }),
  reopen: (id: string, reason = '') => route(`/minutes/${id}/reopen`, { method: 'POST', body: JSON.stringify({ reason }) }),
  send: (id: string) => route<{ requestId: string; signers: number; link: string }>(`/minutes/${id}/send`, { method: 'POST' }),
  status: (id: string, action: 'archive' | 'unarchive' | 'cancel' | 'delete', reason = '') => route(`/minutes/${id}/status`, { method: 'POST', body: JSON.stringify({ action, reason }) }),
  pdfUrl: (id: string, download = false) => `/api/minutes/${id}/pdf${download ? '?download=1' : ''}`,
  /** Uploads an image (re-encoded as JPEG) or an annex; returns the stored key and the address used in the text. */
  upload: async (id: string, file: File, asImage: boolean) => {
    const body: Blob = asImage ? (await toJpeg(file)).blob : file, type = asImage ? 'image/jpeg' : file.type;
    const ticket = await route<{ key: string; url: string; src: string }>(`/minutes/${id}/files`, { method: 'POST', body: JSON.stringify({ contentType: type, size: body.size }) });
    await putToStorage(ticket.url, body, type).catch(() => { throw new Error('O arquivo não pôde ser enviado ao armazenamento. Tente novamente.'); });
    return { key: ticket.key, src: ticket.src, size: body.size, mime: type };
  },
  verify: (code: string) => route<DocumentVerification>(`/public/verify-document/${encodeURIComponent(code)}`),
  verifyFile: (file: File) => { const form = new FormData(); form.append('file', file); return route<FileVerification>('/public/verify-document', { method: 'POST', body: form }); }
};

// Recurring reminders of pending ata signatures (coordination).
export type ReminderSettingsData = { enabled: boolean; intervalDays: number; maxReminders: number; businessDaysOnly: boolean; sendEmail: boolean; saved?: boolean; updatedAt?: string | null };
export type ReminderOverview = {
  settings: ReminderSettingsData; today: string; scheduler: { ready: boolean }; email: { ready: boolean; from: string };
  queue: Array<{ name: string; external: boolean; dueDay: string; due: boolean; lastReminderAt: string | null; hasPhone: boolean; hasEmail: boolean; problem: string; atas: Array<{ requestId: string; label: string; sentAt: string; reminders: number }> }>;
  stopped: Array<{ name: string; label: string; reason: string }>;
  history: Array<{ name: string; day: string; atas: number; channels: string[]; status: 'sending' | 'sent' | 'skipped' | 'failed'; detail: string | null; trigger: 'schedule' | 'manual'; at: string }>;
};
export type RequestReminders = { enabled: boolean; intervalDays: number; maxReminders: number; muted: boolean; signers: Record<string, { reminders: number; lastReminderAt: string | null; nextDay: string | null }> };
export const minuteReminders = {
  overview: (projectId: string) => route<ReminderOverview>(`/minutes/reminders?projectId=${projectId}`),
  save: (projectId: string, s: Omit<ReminderSettingsData, 'saved' | 'updatedAt'>) => route<ReminderOverview>('/minutes/reminders', { method: 'PUT', body: JSON.stringify({ projectId, ...s }) }),
  runNow: (projectId: string) => route<{ summary: { sent: number; failed: number; skipped: number; already: number; deferred: number }; overview: ReminderOverview }>('/minutes/reminders', { method: 'POST', body: JSON.stringify({ projectId }) }),
  ofRequest: (requestId: string) => route<RequestReminders>(`/minutes/reminders/request?requestId=${requestId}`),
  mute: (requestId: string, muted: boolean) => route<RequestReminders>('/minutes/reminders/request', { method: 'POST', body: JSON.stringify({ requestId, muted }) })
};
