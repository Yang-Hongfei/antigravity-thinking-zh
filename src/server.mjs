import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { listConversations, readConversationThinking } from './transcript.mjs';
import { TranslationManager } from './translator.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = dirname(__dirname);
const APP_URI = 'ui://thinking-zh/app.html';
const APP_HTML_PATH = process.env.THINKING_ZH_APP_HTML || join(PLUGIN_ROOT, 'dist', 'app.html');

function resolveDataDir() {
  const fromEnv = process.env.THINKING_ZH_DATA_DIR || process.env.PLUGIN_DATA || '';
  if (fromEnv && !fromEnv.includes('${')) return fromEnv;
  return join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'thinking-zh');
}

const translator = new TranslationManager(resolveDataDir());

/**
 * Build full UI snapshot for a conversation (triggers non-blocking background translations).
 */
function buildState({
  conversationId = '',
  autoFollow,
  forceRetranslate = false,
  forceStepIndex = null,
  forceTurnIndex = null,
} = {}) {
  const settings = translator.getSettings();
  const effectiveAutoFollow = typeof autoFollow === 'boolean' ? autoFollow : settings.autoFollow;
  const conversations = listConversations(30);

  let target = null;
  if (!effectiveAutoFollow && conversationId) {
    target = conversations.find((c) => c.id === conversationId) || null;
  }
  if (!target && conversations.length > 0) {
    target = conversations[0];
  }

  if (!target) {
    return {
      conversations: [],
      activeConversationId: '',
      title: '暂无对话记录',
      updatedAtMs: 0,
      latestTurnIndex: 0,
      steps: [],
      pendingCount: 0,
      settings: sanitizeSettingsForState(settings),
    };
  }

  let parsed;
  try {
    parsed = readConversationThinking(target.transcriptPath);
  } catch (err) {
    return {
      conversations: conversations.map(({ id, title, mtimeMs }) => ({ id, title, mtimeMs })),
      activeConversationId: target.id,
      title: target.title,
      updatedAtMs: target.mtimeMs,
      latestTurnIndex: 0,
      steps: [],
      pendingCount: 0,
      error: `读取对话记录失败: ${err instanceof Error ? err.message : String(err)}`,
      settings: sanitizeSettingsForState(settings),
    };
  }

  const latestTurnIndex =
    parsed.steps.length > 0
      ? parsed.steps.reduce((max, s) => (s.turnIndex > max ? s.turnIndex : max), 0)
      : 0;
  const scope = settings.translateScope === 'all' ? 'all' : 'latest_turn';

  let pendingCount = 0;
  // Translate newest steps first so user sees current step fastest
  const stepResults = new Array(parsed.steps.length);
  for (let i = parsed.steps.length - 1; i >= 0; i -= 1) {
    const step = parsed.steps[i];
    const isLatestTurn = step.turnIndex === latestTurnIndex;
    const allowAutoForStep =
      settings.autoTranslate !== false && (scope === 'all' || isLatestTurn);
    const shouldForce =
      (forceRetranslate && (scope === 'all' || isLatestTurn)) ||
      (forceStepIndex !== null && step.stepIndex === forceStepIndex) ||
      (forceTurnIndex !== null && step.turnIndex === forceTurnIndex);
    const tr = translator.getOrQueue(step.thinking, {
      force: shouldForce,
      autoTranslate: allowAutoForStep,
    });
    if (tr.status === 'translating') pendingCount += 1;
    stepResults[i] = {
      stepIndex: step.stepIndex,
      turnIndex: step.turnIndex,
      turnPrompt: step.turnPrompt,
      createdAt: step.createdAt,
      model: step.model,
      thinkingEn: step.thinking,
      thinkingZh: tr.translated,
      status: tr.status, // 'done' | 'translating' | 'paused' | 'error'
      provider: tr.provider || '',
      error: tr.error || '',
      toolCalls: step.toolCalls,
      hasFinalResponse: step.hasFinalResponse,
    };
  }

  return {
    conversations: conversations.map(({ id, title, mtimeMs }) => ({ id, title, mtimeMs })),
    activeConversationId: target.id,
    title: parsed.title || target.title,
    updatedAtMs: parsed.updatedAtMs,
    latestTurnIndex,
    steps: stepResults,
    pendingCount,
    settings: sanitizeSettingsForState(settings),
  };
}

function sanitizeSettingsForState(s) {
  return {
    engine: s.engine,
    displayMode: s.displayMode,
    autoFollow: s.autoFollow,
    autoTranslate: s.autoTranslate !== false,
    translateScope: s.translateScope === 'all' ? 'all' : 'latest_turn',
    wordTranslateEnabled: s.wordTranslateEnabled !== false,
    proxyUrl: s.proxyUrl || '',
    geminiModel: s.geminiModel,
    openaiBaseUrl: s.openaiBaseUrl,
    openaiModel: s.openaiModel,
    hasGeminiKey: Boolean(s.geminiApiKey && s.geminiApiKey.trim()),
    hasOpenaiKey: Boolean(s.openaiApiKey && s.openaiApiKey.trim()),
  };
}

const server = new McpServer({
  name: 'thinking-zh',
  version: '1.0.0',
});

// 1. Register UI HTML Resource
registerAppResource(
  server,
  '中文思考过程面板',
  APP_URI,
  {
    description: '实时将 Antigravity 内部英文思考过程翻译为中文展示的侧边栏界面',
    mimeType: RESOURCE_MIME_TYPE,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => {
    const html = existsSync(APP_HTML_PATH)
      ? readFileSync(APP_HTML_PATH, 'utf8')
      : '<!doctype html><html><body><p>UI bundle missing. Run npm run build:ui.</p></body></html>';
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  }
);

// 2. Entrypoint tool (aux_pane + global sidebar + callable by model on user request)
registerAppTool(
  server,
  'open_thinking_zh',
  {
    title: '中文思考',
    description:
      '打开「中文思考过程」侧边栏面板，实时将模型内部英文思考翻译为中文展示（完全不改变模型内部英文推理，不污染模型上下文）。',
    inputSchema: {
      conversationId: z
        .string()
        .optional()
        .describe('可选：指定要查看的对话 ID；留空则自动跟随最新活跃对话。'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: '中文思考' },
          { type: 'global', title: '中文思考' },
        ],
      },
    },
  },
  async (args = {}) => {
    const conversationId = typeof args?.conversationId === 'string' ? args.conversationId : '';
    const state = buildState({
      conversationId,
      autoFollow: conversationId ? false : undefined,
    });
    return {
      content: [
        {
          type: 'text',
          text: `已打开「中文思考」侧边栏面板（当前对话共 ${state.steps.length} 条思考记录）。`,
        },
      ],
      structuredContent: state,
    };
  }
);

// 3. App-only tools (hidden from model -> 0 token cost & 0 context pollution)
const APP_ONLY_META = { ui: { visibility: ['app'] } };

registerAppTool(
  server,
  'app_get_state',
  {
    title: 'Get Thinking State',
    description: 'App-only: poll latest thinking steps and translation status.',
    inputSchema: {
      conversationId: z.string().optional(),
      autoFollow: z.boolean().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    const state = buildState({
      conversationId: args?.conversationId || '',
      autoFollow: args?.autoFollow,
    });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: state,
    };
  }
);

registerAppTool(
  server,
  'app_retranslate',
  {
    title: 'Retranslate Thinking',
    description: 'App-only: force retranslate one step, one turn, or active scope in current conversation.',
    inputSchema: {
      conversationId: z.string().optional(),
      stepIndex: z.number().optional(),
      turnIndex: z.number().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    const hasStep = typeof args?.stepIndex === 'number';
    const hasTurn = typeof args?.turnIndex === 'number';
    const state = buildState({
      conversationId: args?.conversationId || '',
      autoFollow: args?.conversationId ? false : undefined,
      forceRetranslate: !hasStep && !hasTurn,
      forceStepIndex: hasStep ? args.stepIndex : null,
      forceTurnIndex: hasTurn ? args.turnIndex : null,
    });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: state,
    };
  }
);

registerAppTool(
  server,
  'app_get_settings',
  {
    title: 'Get Full Settings',
    description: 'App-only: return full user settings including saved keys for the settings form.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const full = translator.getSettings();
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { settings: full },
    };
  }
);

registerAppTool(
  server,
  'app_save_settings',
  {
    title: 'Save Settings',
    description: 'App-only: save translation engine and UI display settings.',
    inputSchema: {
      engine: z.enum(['auto', 'google-c5', 'google-gtx', 'mymemory', 'gemini', 'openai']).optional(),
      displayMode: z.enum(['zh', 'bilingual']).optional(),
      autoFollow: z.boolean().optional(),
      autoTranslate: z.boolean().optional(),
      translateScope: z.enum(['latest_turn', 'all']).optional(),
      wordTranslateEnabled: z.boolean().optional(),
      proxyUrl: z.string().optional(),
      geminiApiKey: z.string().optional(),
      geminiModel: z.string().optional(),
      openaiBaseUrl: z.string().optional(),
      openaiApiKey: z.string().optional(),
      openaiModel: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    const saved = translator.updateSettings(args);
    return {
      content: [{ type: 'text', text: 'saved' }],
      structuredContent: { settings: sanitizeSettingsForState(saved) },
    };
  }
);

registerAppTool(
  server,
  'app_test_translation',
  {
    title: 'Test Translation Engine',
    description: 'App-only: run a quick test translation with provided settings.',
    inputSchema: {
      engine: z.enum(['auto', 'google-c5', 'google-gtx', 'mymemory', 'gemini', 'openai']).optional(),
      proxyUrl: z.string().optional(),
      geminiApiKey: z.string().optional(),
      geminiModel: z.string().optional(),
      openaiBaseUrl: z.string().optional(),
      openaiApiKey: z.string().optional(),
      openaiModel: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    const merged = { ...translator.getSettings(), ...args };
    const sample =
      'Analyzing the codebase structure and verifying API compatibility before modifying the configuration file.';
    const started = Date.now();
    try {
      const res = await translator.translateNow(sample, merged);
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          ok: true,
          translated: res.translated,
          provider: res.provider,
          latencyMs: Date.now() - started,
        },
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: 'error' }],
        structuredContent: {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          latencyMs: Date.now() - started,
        },
      };
    }
  }
);

registerAppTool(
  server,
  'app_translate_snippet',
  {
    title: 'Translate Selected Word or Phrase',
    description: 'App-only: translate a user-selected word or phrase between English and Chinese.',
    inputSchema: {
      text: z.string(),
      targetLang: z.enum(['auto', 'zh-CN', 'en']).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    try {
      const res = await translator.translateSnippet(args?.text || '', args?.targetLang || 'auto');
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          ok: true,
          ...res,
        },
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: 'error' }],
        structuredContent: {
          ok: false,
          orig: String(args?.text || ''),
          error: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }
);

registerAppTool(
  server,
  'app_tts_audio',
  {
    title: 'Synthesize Pronunciation Audio',
    description: 'App-only: synthesize EN/ZH pronunciation MP3 data URL for a selected word or phrase.',
    inputSchema: {
      text: z.string(),
      lang: z.enum(['auto', 'en', 'zh-CN']).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    try {
      const res = await translator.synthesizeTtsDataUrl(args?.text || '', args?.lang || 'auto');
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          ok: true,
          ...res,
        },
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: 'error' }],
        structuredContent: {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }
);

registerAppTool(
  server,
  'app_clear_cache',
  {
    title: 'Clear Translation Cache',
    description: 'App-only: clear cached translations.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    translator.clearCache();
    return {
      content: [{ type: 'text', text: 'cleared' }],
      structuredContent: { ok: true },
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
