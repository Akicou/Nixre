import { describe, expect, it } from 'vitest';
import { LOCAL_MODEL, modelLabel } from './aiApi';

describe('modelLabel', () => {
  it('drops a single vendor prefix', () => {
    expect(modelLabel('deepseek/deepseek-v4.1-flash-1017')).toBe('deepseek-v4.1-flash-1017');
    expect(modelLabel('anthropic/claude-sonnet-5')).toBe('claude-sonnet-5');
  });

  it('keeps bare ids, ids with deeper paths and the local sentinel', () => {
    expect(modelLabel('deepseek-chat')).toBe('deepseek-chat');
    expect(modelLabel('accounts/fireworks/models/llama-v3')).toBe('accounts/fireworks/models/llama-v3');
    expect(modelLabel(LOCAL_MODEL)).toBe('loaded model ⟳');
  });
});
