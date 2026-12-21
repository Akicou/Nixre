// The sandbox image bakes in backend/agent-sandbox/nixre.mjs, a plain copy of
// cli/nixre.mjs. A copy (not a named build context) keeps every builder
// working, including the host updater and the isolated upgrade check, whose
// docker CLI has no buildx and so no --build-context.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../../', import.meta.url);
const read = rel => readFileSync(new URL(rel, root), 'utf8');

test('sandbox copy of the nixre CLI is byte-identical to cli/nixre.mjs', () => {
  assert.ok(read('backend/agent-sandbox/nixre.mjs') === read('cli/nixre.mjs'),
    'Run: cp cli/nixre.mjs backend/agent-sandbox/nixre.mjs');
});

test('sandbox Dockerfile copies the CLI from its own context, without BuildKit-only syntax', () => {
  const dockerfile = read('backend/agent-sandbox/Dockerfile');
  assert.match(dockerfile, /^COPY nixre\.mjs \/usr\/local\/bin\/nixre$/m);
  assert.match(dockerfile, /nixre --version/);
  assert.doesNotMatch(dockerfile, /--from=cli|--chmod/);
});

test('no builder still passes the retired cli named context', () => {
  for (const file of ['docker-compose.yml', '.github/workflows/ci.yml', 'scripts/updater/driver.mjs', 'scripts/test-docker-upgrade.mjs']) {
    assert.doesNotMatch(read(file), /additional_contexts|build-contexts?\b.*cli|cli=/, file);
  }
});
