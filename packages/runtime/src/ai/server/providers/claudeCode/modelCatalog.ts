import { homedir } from 'node:os';
import { query, type ModelInfo } from '@anthropic-ai/claude-agent-sdk';
import { claudePlatformEnvironment, managedClaudeEnvironment } from '../../../../electron/managedClaudeEnvironment';
import { withClaudeCustomModels, type ClaudeCustomModelOption } from '../../../claudeCustomModels';
import {
  baseContextWindowForVariant,
  CLAUDE_CODE_MODEL_LABELS,
  CLAUDE_CODE_PINNED_SDK_MODELS,
  CLAUDE_CODE_VARIANTS_WITH_1M,
  CLAUDE_CODE_VARIANT_VERSIONS,
  normalizeClaudeCodeVariant,
} from '../../../modelConstants';
import { CLAUDE_CODE_VARIANTS, ModelIdentifier, type AIModel } from '../../types';
import { resolveClaudeAgentCliPath } from './cliPathResolver';

// Use the bundled binary only. Opening a picker must never load a project's
// hooks, tools, MCP servers or custom executable, or send a model prompt.
async function readSdkModels(): Promise<ModelInfo[]> {
  const pathToClaudeCodeExecutable = await resolveClaudeAgentCliPath();
  const session = query({
    prompt: (async function* () {})(),
    options: {
      pathToClaudeCodeExecutable,
      cwd: homedir(),
      env: managedClaudeEnvironment(claudePlatformEnvironment()),
      settingSources: [],
      settings: { disableAllHooks: true },
      settingsDelivery: 'initialize',
      strictMcpConfig: true,
      tools: [],
      persistSession: false,
    },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      session.supportedModels(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Claude model discovery timed out')), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    session.close();
  }
}

function additionalModels(rows: ModelInfo[]): ClaudeCustomModelOption[] {
  const known = new Set(Object.values(CLAUDE_CODE_PINNED_SDK_MODELS));
  const options: ClaudeCustomModelOption[] = [];
  for (const row of rows) {
    // "default" and short aliases can resolve to the same concrete ID.
    // Pin the selected release even if a future SDK moves the alias again.
    const model = row.resolvedModel || row.value;
    const match = /^claude-([a-z]+)-[a-z0-9-]+$/.exec(model);
    if (!match || row.value === 'default' || known.has(model)) continue;
    known.add(model);
    const family = normalizeClaudeCodeVariant(match[1]);
    options.push({
      model,
      label: row.displayName || model,
      behavesAs: family ? CLAUDE_CODE_PINNED_SDK_MODELS[family] : undefined,
    });
  }
  return options;
}

// Both providers use the same bundled SDK. Share in-flight work and cache
// only its extra rows. Workspace modelPicker settings are read on every call.
let cached: { expires: number; options: Promise<ClaudeCustomModelOption[]> } | undefined;

function discoverModels(): Promise<ClaudeCustomModelOption[]> {
  if (cached && Date.now() < cached.expires) return cached.options;
  const options = readSdkModels().then(additionalModels).catch((error) => {
    console.warn('[Claude] Using built-in model catalog:', error);
    cached = { expires: Date.now() + 60_000, options: Promise.resolve([]) };
    return [];
  });
  cached = { expires: Date.now() + 60 * 60_000, options };
  return options;
}

export function getClaudeCodeModels(
  provider: 'claude-code' | 'claude-code-cli',
  workspacePath?: string,
): Promise<AIModel[]> {
  const prefix = provider === 'claude-code' ? 'Claude Agent' : 'Claude Code CLI';
  const models: AIModel[] = [];
  for (const variant of CLAUDE_CODE_VARIANTS) {
    const name = `${prefix} · ${CLAUDE_CODE_MODEL_LABELS[variant]} ${CLAUDE_CODE_VARIANT_VERSIONS[variant]}`;
    models.push({
      id: ModelIdentifier.create(provider, variant).combined,
      name,
      provider,
      maxTokens: variant === 'sonnet' || variant === 'sonnet-5-5' ? 128000 : 8192,
      contextWindow: baseContextWindowForVariant(variant),
    });
    if (CLAUDE_CODE_VARIANTS_WITH_1M.includes(variant)) {
      models.push({
        id: ModelIdentifier.create(provider, `${variant}-1m`).combined,
        name: `${name} (1M)`,
        provider,
        maxTokens: 8192,
        contextWindow: 1_000_000,
      });
    }
  }
  return withClaudeCustomModels(provider, models, workspacePath, discoverModels);
}
