import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

/** Every `*.controller.ts` under src/modules (all controllers live in such files). */
function controllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return controllerFiles(path);
    return entry.name.endsWith('.controller.ts') ? [path] : [];
  });
}

function paths(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value ?? '/'];
  return list.map(String);
}

/** `/a/:id/` and `a/:other` are the same route to Express. */
function normalise(prefix: string, path: string): string {
  const joined = `/${prefix}/${path}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
  return joined.replace(/:[^/]+/g, ':');
}

describe('routes', () => {
  it('no two handlers share a method and path (audit TEST-1: POST /events)', () => {
    const owners = new Map<string, string[]>();
    for (const file of controllerFiles(join(__dirname, 'modules'))) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const exported = require(file) as Record<string, unknown>;
      for (const [name, value] of Object.entries(exported)) {
        if (typeof value !== 'function') continue;
        const prefixes = Reflect.getMetadata(PATH_METADATA, value) as unknown;
        if (prefixes === undefined) continue; // not a controller
        const proto = (value as { prototype: object }).prototype;
        for (const key of Object.getOwnPropertyNames(proto)) {
          const handler = (proto as Record<string, unknown>)[key];
          if (key === 'constructor' || typeof handler !== 'function') continue;
          const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
          if (method === undefined) continue;
          const handlerPaths = paths(Reflect.getMetadata(PATH_METADATA, handler));
          for (const prefix of paths(prefixes)) {
            for (const path of handlerPaths) {
              const route = `${RequestMethod[method]} ${normalise(prefix, path)}`;
              owners.set(route, [...(owners.get(route) ?? []), `${name}.${key}`]);
            }
          }
        }
      }
    }
    expect(owners.size).toBeGreaterThan(100);
    const clashes = [...owners].filter(([, handlers]) => handlers.length > 1);
    expect(clashes).toEqual([]);
  });
});
