/**
 * @jest-environment node
 */
import { POST } from '@/app/api/admin/upload-image/route';
import { isAdminAuthenticated } from '@/lib/auth/admin/admin';

const save = jest.fn();
jest.mock('server-only', () => ({}), { virtual: true });
jest.mock('@/lib/firebase-admin', () => ({
  adminStorage: { bucket: () => ({ name: 'b', file: () => ({ save }) }) },
}));
jest.mock('@/lib/auth/admin/admin', () => ({ isAdminAuthenticated: jest.fn() }));

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

function request(content: Buffer | string, folder = 'properties') {
  const form = new FormData();
  form.append('file', new Blob([content as BlobPart], { type: 'image/png' }), 'foto.png');
  form.append('folder', folder);
  return new Request('http://localhost/api/admin/upload-image', { method: 'POST', body: form }) as never;
}

describe('POST /api/admin/upload-image', () => {
  beforeEach(() => {
    save.mockClear();
    (isAdminAuthenticated as jest.Mock).mockResolvedValue(true);
  });

  it('sin sesión no guarda nada', async () => {
    (isAdminAuthenticated as jest.Mock).mockResolvedValue(false);
    expect((await POST(request(PNG))).status).toBe(401);
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    ['un SVG disfrazado de PNG', '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>', 'properties'],
    ['un HTML', '<html><script>1</script></html>', 'properties'],
    ['una carpeta no permitida', PNG, '../otra'],
  ])('rechaza %s', async (_name, content, folder) => {
    expect((await POST(request(content, folder))).status).toBe(400);
    expect(save).not.toHaveBeenCalled();
  });

  it('guarda una foto y devuelve su URL con token', async () => {
    const res = await POST(request(PNG));
    expect(res.status).toBe(200);
    expect((await res.json()).url).toMatch(/firebasestorage\.googleapis\.com.*properties%2F.*\.png\?alt=media&token=/);
    expect(save).toHaveBeenCalledTimes(1);
  });
});
