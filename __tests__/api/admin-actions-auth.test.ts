/**
 * @jest-environment node
 *
 * Las acciones de servidor se pueden invocar por POST sin pasar por el panel:
 * cada una tiene que comprobar la sesión por sí misma.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(process.cwd(), 'app/admin');
const actionFiles = (readdirSync(root, { recursive: true }) as string[])
  .filter((f) => /\.tsx?$/.test(f))
  .filter((f) => /^\s*(\/\*[\s\S]*?\*\/\s*|\/\/.*\n\s*)*['"]use server['"]/.test(readFileSync(join(root, f), 'utf8')));

describe('acciones del panel', () => {
  it('se encuentran', () => expect(actionFiles.length).toBeGreaterThanOrEqual(10));

  it.each(actionFiles)('%s exige sesión en cada función exportada', (file) => {
    const source = readFileSync(join(root, file), 'utf8');
    const exported = source.match(/^export\s+(async\s+function|const)\s+\w+/gm) ?? [];
    const guards = source.match(/await requireAdminAuth\(\);/g) ?? [];
    expect(guards).toHaveLength(exported.length);
  });
});
