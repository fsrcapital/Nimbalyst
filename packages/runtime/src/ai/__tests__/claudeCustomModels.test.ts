// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveClaudeCodeModelVariant } from '../server/types';
import { getClaudeCodeModels } from '../server/providers/claudeCode/modelCatalog';
import {
  behavesAsVariantForModelId,
  resolveClaudeModelPicker,
  setClaudeModelPickerSource,
  variantForBehavesAs,
  withClaudeCustomModels,
} from '../claudeCustomModels';
import type { AIModel } from '../server/types';

const sdk = vi.hoisted(() => ({ supportedModels: vi.fn(), close: vi.fn() }));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: () => sdk }));
vi.mock('../server/providers/claudeCode/cliPathResolver', () => ({
  resolveClaudeAgentCliPath: async () => 'bundled-claude',
}));

describe('Claude Agent and CLI catalogs', () => {
  afterEach(() => {
    setClaudeModelPickerSource(null);
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('merges an SDK release once, keeps pinned rows and sends its exact ID', async () => {
    sdk.supportedModels.mockResolvedValueOnce([
      { value: 'default', resolvedModel: 'claude-opus-5-7', displayName: 'Default' },
      { value: 'opus', resolvedModel: 'claude-opus-5-7', displayName: 'Opus 5.7' },
      { value: 'claude-opus-5-7', displayName: 'Duplicate' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6' },
      { value: 'claude-opus-5-5', displayName: 'Opus 5.5' },
      { value: 'unresolved' },
    ]);
    const catalogs = await Promise.all([
      getClaudeCodeModels('claude-code'), getClaudeCodeModels('claude-code-cli'),
    ]);
    expect(sdk.supportedModels).toHaveBeenCalledOnce();
    expect(sdk.close).toHaveBeenCalledOnce();
    for (const models of catalogs) {
      const provider = models[0].provider;
      const extra = models.filter(m => m.id.includes('custom/'));
      expect(extra.map(m => m.id)).toEqual([`${provider}:custom/claude-opus-5-7`]);
      expect(extra[0].name).toContain('Opus 5.7');
      expect(resolveClaudeCodeModelVariant(extra[0].id, 'opus')).toBe('claude-opus-5-7');
      expect(behavesAsVariantForModelId(extra[0].id)).toBe('opus');
      for (const family of ['opus', 'sonnet']) {
        expect(models.find(m => m.id === `${provider}:${family}`)?.name).toContain('5.6');
        expect(models.find(m => m.id === `${provider}:${family}-5-5`)?.name).toContain('5.5');
      }
    }

    setClaudeModelPickerSource(async workspace => ({
      options: [{ model: 'claude-opus-5-7', label: 'My model' }],
      replaceBuiltInOptions: workspace === '/replace',
    }));
    const custom = await getClaudeCodeModels('claude-code', '/custom');
    expect(custom.filter(m => m.id.endsWith('claude-opus-5-7')).map(m => m.name))
      .toEqual(['Claude Agent · My model']);
    expect(await getClaudeCodeModels('claude-code', '/replace')).toHaveLength(1);
    expect(sdk.supportedModels).toHaveBeenCalledOnce();
  });

  it('closes a stalled SDK and serves built-ins, then retries after the cooldown', async () => {
    vi.useFakeTimers();
    // Isolate the process-wide SDK cache from the successful discovery test.
    vi.resetModules();
    const { getClaudeCodeModels } = await import('../server/providers/claudeCode/modelCatalog');
    sdk.supportedModels.mockReturnValueOnce(new Promise(() => {}));
    const pending = getClaudeCodeModels('claude-code');
    await vi.advanceTimersByTimeAsync(3001);
    expect((await pending).map(m => m.id)).toContain('claude-code:opus');
    expect(sdk.close).toHaveBeenCalledOnce();
    await getClaudeCodeModels('claude-code-cli');
    expect(sdk.supportedModels).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(61_000);
    sdk.supportedModels.mockResolvedValueOnce([{ value: 'claude-sonnet-6', displayName: 'Sonnet 6' }]);
    expect((await getClaudeCodeModels('claude-code'))[0].id).toBe('claude-code:custom/claude-sonnet-6');
  });
});

const builtIns: AIModel[] = [{ id: 'claude-code:opus', name: 'Claude Agent · Opus 5.6', provider: 'claude-code' }];

describe('resolveClaudeModelPicker', () => {
  it('takes the highest-precedence modelPicker wholesale and drops unusable entries', () => {
    const user = { modelPicker: { options: [{ model: 'UserOnly' }], replaceBuiltInOptions: true } };
    const project = {
      modelPicker: {
        options: [{ model: 'Fast', label: 'Fast Combo', behavesAs: 'claude-opus-4-8' }, { model: '  ' }, { label: 'no model' }, { model: 'Fast' }],
      },
    };
    const picker = resolveClaudeModelPicker([user, project, { env: {} }]);
    expect(picker.options).toEqual([{ model: 'Fast', label: 'Fast Combo', description: undefined, behavesAs: 'claude-opus-4-8' }]);
    expect(picker.replaceBuiltInOptions).toBe(false);
  });

  it('never hides built-ins when there is nothing to replace them with', () => {
    expect(resolveClaudeModelPicker([{ modelPicker: { options: [], replaceBuiltInOptions: true } }]).replaceBuiltInOptions).toBe(false);
  });
});

describe('withClaudeCustomModels', () => {
  afterEach(() => setClaudeModelPickerSource(null));

  it('adds custom rows ahead of built-ins, or replaces them, using behavesAs for capabilities', async () => {
    setClaudeModelPickerSource(async () => ({
      options: [{ model: 'Fast', label: 'Fast Combo', behavesAs: 'claude-opus-4-8' }, { model: 'Plain' }],
      replaceBuiltInOptions: false,
    }));
    const models = await withClaudeCustomModels('claude-code-cli', builtIns, '/ws');
    expect(models.map((m) => m.id)).toEqual(['claude-code-cli:custom/Fast', 'claude-code-cli:custom/Plain', 'claude-code:opus']);
    expect(models[0]).toMatchObject({ name: 'Claude Code CLI · Fast Combo', contextWindow: 1_000_000, behavesAs: 'claude-opus-4-8' });
    expect(models[1].contextWindow).toBe(200_000);
    expect(behavesAsVariantForModelId('claude-code:custom/Fast')).toBe('opus-4-8');
    expect(behavesAsVariantForModelId('claude-code:custom/Plain')).toBeUndefined();

    setClaudeModelPickerSource(async () => ({ options: [{ model: 'Smart' }], replaceBuiltInOptions: true }));
    expect((await withClaudeCustomModels('claude-code', builtIns, '/ws')).map((m) => m.id)).toEqual(['claude-code:custom/Smart']);
  });

  it('maps behavesAs ids to built-in variants', () => {
    expect(variantForBehavesAs('claude-sonnet-5-6')).toBe('sonnet');
    expect(variantForBehavesAs('claude-sonnet-5-5')).toBe('sonnet-5-5');
    expect(variantForBehavesAs('claude-haiku-5-5')).toBe('haiku');
    expect(variantForBehavesAs('claude-haiku-4-5-20251001')).toBe('haiku-4-5');
    expect(variantForBehavesAs('gpt-5')).toBeUndefined();
  });
});
