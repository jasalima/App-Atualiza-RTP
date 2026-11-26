import { describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ session: vi.fn(), grant: vi.fn() }));
vi.mock('../lib/modules', () => ({ requireModule: m.session }));
vi.mock('../lib/db', () => ({ sql: () => m.grant() }));
import { requireReminderManager } from '../lib/minute-reminders-access';
const P = '11111111-1111-4111-8111-111111111111';

describe('quem ajusta a cobrança automática', () => {
  it('a coordenação ajusta', async () => {
    m.session.mockResolvedValue({ user: { id: 'c' }, role: 'coordinator' });
    await expect(requireReminderManager(P)).resolves.toMatchObject({ role: 'coordinator' });
  });
  it('o responsável pelo envio das atas ajusta, mesmo com conta somente de assinatura', async () => {
    m.session.mockResolvedValue({ user: { id: 'nilson' }, role: 'signer' }); m.grant.mockResolvedValue([{ '?column?': 1 }]);
    await expect(requireReminderManager(P)).resolves.toMatchObject({ role: 'signer' });
  });
  it('quem só tem o módulo de atas não ajusta', async () => {
    m.session.mockResolvedValue({ user: { id: 'x' }, role: 'signer' }); m.grant.mockResolvedValue([]);
    await expect(requireReminderManager(P)).rejects.toMatchObject({ status: 403 });
  });
});
