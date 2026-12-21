// The sandbox Dockerfile does `COPY --from=cli`, a named build context. A
// builder that forgets to pass it fails with "failed to resolve source
// metadata for docker.io/library/cli". Every place that builds the image
// must supply it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../../../', import.meta.url);
const read = rel => readFileSync(new URL(rel, root), 'utf8');

test('sandbox Dockerfile still needs the cli context (keep this test in step)', () => {
  assert.match(read('backend/agent-sandbox/Dockerfile'), /COPY --from=cli\b/);
});

test('every builder of the sandbox image passes the cli build context', () => {
  const compose = read('docker-compose.yml');
  const block = compose.slice(compose.indexOf('  nixre-agent-sandbox:'), compose.indexOf('  nixre-db:'));
  assert.match(block, /additional_contexts:\s*\n\s*cli: \.\/cli/, 'docker-compose.yml');

  assert.match(read('.github/workflows/ci.yml'), /name: nixre-agent-sandbox, context: backend\/agent-sandbox,[^}]*contexts: 'cli=\.\/cli'/, 'ci.yml matrix');
  assert.match(read('.github/workflows/ci.yml'), /build-contexts: \$\{\{ matrix\.contexts \}\}/, 'ci.yml build step');

  assert.match(read('scripts/updater/driver.mjs'), /'backend\/agent-sandbox' \? \['--build-context', `cli=/, 'updater driver');

  const upgrade = read('scripts/test-docker-upgrade.mjs');
  for (const line of upgrade.split('\n').filter(l => /inner\(\['build'/.test(l) && l.includes('agent-sandbox'))) {
    assert.match(line, /'--build-context', 'cli=\/check\/cli'/, 'test-docker-upgrade.mjs build');
  }
  assert.match(upgrade, /cpSync\(path\.join\(root, 'cli', 'nixre\.mjs'\)/, 'test-docker-upgrade.mjs copies the CLI into its context');
});
