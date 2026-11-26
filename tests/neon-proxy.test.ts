import { describe, expect, it } from 'vitest';
import { neonRewrites, viaApp } from '../lib/neon-proxy';

describe('acesso ao Neon pelo domínio do app', () => {
  it('leva o link assinado para o app sem mexer em caminho e assinatura', () => {
    const signed = 'https://abc.storage.c-6.us-east-2.aws.neon.tech/rtp-private/p1/u1/photos/x.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&response-content-disposition=inline%3B%20filename%2A%3DUTF-8%27%27Rela%C3%A7%C3%A3o.pdf&X-Amz-Signature=ab12';
    expect(viaApp(signed)).toBe('/_neon/storage/rtp-private/p1/u1/photos/x.jpg?X-Amz-Algorithm=AWS4-HMAC-SHA256&response-content-disposition=inline%3B%20filename%2A%3DUTF-8%27%27Rela%C3%A7%C3%A3o.pdf&X-Amz-Signature=ab12');
  });
  it('não altera endereços que não são do Neon', () => {
    expect(viaApp('https://exemplo.org/a.pdf')).toBe('https://exemplo.org/a.pdf');
    expect(viaApp('/api/minutes/x/asset')).toBe('/api/minutes/x/asset');
    expect(viaApp('https://evilneon.tech/x')).toBe('https://evilneon.tech/x');
  });
  it('gera os redirecionamentos só para o que está configurado', () => {
    expect(neonRewrites({ data: 'https://ep-x.apirest.c-6.us-east-2.aws.neon.tech/neondb/rest/v1/', storage: 'https://s.neon.tech' })).toEqual([
      { source: '/_neon/data/:path*', destination: 'https://ep-x.apirest.c-6.us-east-2.aws.neon.tech/neondb/rest/v1/:path*' },
      { source: '/_neon/storage/:path*', destination: 'https://s.neon.tech/:path*' }
    ]);
    expect(neonRewrites({ data: '', storage: 'inválido' })).toEqual([]);
  });
});
