// The label scan function as `netlify deploy` ships it.
//
// The other tests of this function import its source, as ES modules. The
// deploy does not: it bundles each function with zip-it-and-ship-it, whose
// default for an `.mts` function that exports `handler` is esbuild to
// CommonJS. A bundle is other code than its source in exactly the ways that
// stop a function loading: what the bundler keeps of a dependency, and what
// it makes of `import.meta`. The scan reads the export with the match
// tracker's `parseRecord`, so it bundles code from a widget made for the
// browser, and this is the only place that sees what comes of that.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** zip-it-and-ship-it as netlify-cli has it: the one `netlify deploy` bundles the functions with. */
async function bundler() {
  const require = createRequire(import.meta.url);
  const cli = dirname(require.resolve('netlify-cli/package.json'));
  const entry = createRequire(join(cli, 'package.json')).resolve('@netlify/zip-it-and-ship-it');
  return (await import(pathToFileURL(entry).href)) as {
    zipFunctions: (
      src: string,
      dest: string,
      options: { archiveFormat: 'none'; basePath: string; config: Record<string, object> }
    ) => Promise<Array<{ name: string; path: string; bundler?: string }>>;
  };
}

/** Every file under `dir`, by its path from it. */
function filesIn(dir: string, from = ''): string[] {
  return readdirSync(join(dir, from)).flatMap((name) => {
    const path = join(from, name);
    return statSync(join(dir, path)).isDirectory() ? filesIn(dir, path) : [path];
  });
}

describe('the label scan function as netlify deploy bundles it', () => {
  let out = '';
  let bundle = '';

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), 'label-scan-bundle-'));
    const { zipFunctions } = await bundler();
    const built = await zipFunctions(join(ROOT, 'netlify/functions'), out, {
      archiveFormat: 'none',
      basePath: ROOT,
      // netlify.toml sets nothing for the functions but their directory.
      config: { '*': {} },
    });
    bundle = built.find((fn) => fn.name === 'pipeline-labels-background')!.path;
  }, 60_000);

  afterAll(() => {
    if (out) rmSync(out, { recursive: true, force: true });
  });

  it('loads in Node, and answers', () => {
    const run = [
      `const fn = require(${JSON.stringify(join(bundle, 'pipeline-labels-background.js'))});`,
      // No environment: the handler says it is not configured, and answers 202 as it always does.
      `fn.handler({ queryStringParameters: { outputVideoId: 'x' }, headers: {} })`,
      `  .then((answer) => process.stdout.write(JSON.stringify(answer)));`,
    ].join('\n');
    const answer = execFileSync(process.execPath, ['-e', run], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    expect(JSON.parse(answer)).toEqual({ statusCode: 202 });
  });

  it('ships none of the widget’s fonts', () => {
    expect(filesIn(bundle).filter((file) => /\.woff2?$/.test(file))).toEqual([]);
  });
});
