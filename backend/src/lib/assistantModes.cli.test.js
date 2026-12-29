import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getMode } from './assistantModes.js';

test('modes with run_command are told about the preinstalled, pre-authenticated nixre CLI', () => {
  for (const id of ['agent', 'debug']) {
    const prompt = getMode(id).systemPrompt;
    assert.match(prompt, /<nixre_cli>/, id);
    assert.match(prompt, /already logged in/, id);
    assert.match(prompt, /never\s+ask the user for a token/i, id);
    assert.match(prompt, /--reveal` is refused/, id);
  }
  // Ask and Plan have no run_command; the block would only invite tool errors.
  for (const id of ['ask', 'plan']) assert.doesNotMatch(getMode(id).systemPrompt, /<nixre_cli>/, id);
});
