import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { smartFetch, resolveProxyUrl } from './http-client.mjs';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const DEFAULT_SETTINGS = {
  engine: 'auto', // 'auto' | 'google-c5' | 'google-gtx' | 'mymemory' | 'gemini' | 'openai'
  displayMode: 'zh', // 'zh' | 'bilingual'
  autoFollow: true,
  autoTranslate: true, // 自动后台翻译思考过程开关
  translateScope: 'latest_turn', // 'latest_turn' (仅最新一轮) | 'all' (全部轮次)
  wordTranslateEnabled: true, // 划词翻译/朗读悬浮按钮开关
  proxyUrl: '', // 留空自动读取环境变量或 Windows 系统代理；填 direct 可强制直连
  geminiApiKey: '',
  geminiModel: 'gemini-2.5-flash',
  openaiBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
  openaiApiKey: '',
  openaiModel: 'glm-4-flash',
};

const MAX_CACHE_ENTRIES = 2000;

function sha256(str) {
  return createHash('sha256').update(str, 'utf8').digest('hex').slice(0, 24);
}

/**
 * Heuristic check: returns true if text is already mostly Chinese.
 */
export function isMostlyChinese(text = '') {
  const cleaned = text.replace(/[`*_#>\-\d\s.,!?;:()\[\]{}"'\/\\|+=~@%^&]/g, '');
  if (!cleaned) return false;
  const cjk = cleaned.match(/[\u4e00-\u9fff]/g) || [];
  return cjk.length / cleaned.length >= 0.35;
}

/**
 * Split text into chunks <= maxChars preserving paragraph boundaries.
 */
function chunkText(text, maxChars = 1200) {
  const paragraphs = text.split(/\n{2,}/);
  const chunks = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    if (trimmed.length <= maxChars) {
      chunks.push(trimmed);
      continue;
    }
    // Split long paragraph by lines or sentences
    const sentences = trimmed.split(/(?<=[.!?。！？\n])\s+/);
    let buf = '';
    for (const s of sentences) {
      if (buf && buf.length + s.length + 1 > maxChars) {
        chunks.push(buf.trim());
        buf = s;
      } else {
        buf = buf ? `${buf} ${s}` : s;
      }
      while (buf.length > maxChars) {
        chunks.push(buf.slice(0, maxChars));
        buf = buf.slice(maxChars);
      }
    }
    if (buf.trim()) chunks.push(buf.trim());
  }

  return chunks;
}

async function translateGoogleC5(text, targetLang = 'zh-CN', proxyUrl = '') {
  const chunks = chunkText(text, 1200);
  const out = [];
  for (const chunk of chunks) {
    const url =
      `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${encodeURIComponent(targetLang)}&q=` +
      encodeURIComponent(chunk);
    const res = await smartFetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      timeoutMs: 10000,
      proxyUrl,
    });
    if (!res.ok) throw new Error(`Google-C5 HTTP ${res.status}`);
    const data = await res.json();
    let translated = '';
    if (Array.isArray(data)) {
      if (typeof data[0] === 'string') {
        translated = data.join('');
      } else if (Array.isArray(data[0]) && typeof data[0][0] === 'string') {
        translated = data.map((item) => (Array.isArray(item) ? item[0] : String(item))).join('');
      }
    }
    if (!translated) throw new Error('Google-C5 returned empty translation');
    out.push(translated.trim());
  }
  return out.join('\n\n');
}

async function translateGoogleGtx(text, targetLang = 'zh-CN', proxyUrl = '') {
  const chunks = chunkText(text, 1200);
  const out = [];
  for (const chunk of chunks) {
    const url =
      `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=` +
      encodeURIComponent(chunk);
    const res = await smartFetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      timeoutMs: 10000,
      proxyUrl,
    });
    if (!res.ok) throw new Error(`Google-GTX HTTP ${res.status}`);
    const data = await res.json();
    const translated = Array.isArray(data?.[0]) ? data[0].map((seg) => seg?.[0] || '').join('') : '';
    if (!translated) throw new Error('Google-GTX returned empty translation');
    out.push(translated.trim());
  }
  return out.join('\n\n');
}

async function translateMyMemory(text, targetLang = 'zh-CN', proxyUrl = '') {
  // MyMemory GET limit is ~500 bytes per request
  const pair = targetLang === 'en' ? 'zh-CN|en' : 'en|zh-CN';
  const chunks = chunkText(text, 420);
  const out = [];
  for (const chunk of chunks) {
    const url =
      'https://api.mymemory.translated.net/get?q=' +
      encodeURIComponent(chunk) +
      `&langpair=${encodeURIComponent(pair)}`;
    const res = await smartFetch(url, {
      headers: { 'User-Agent': USER_AGENT },
      timeoutMs: 10000,
      proxyUrl,
    });
    if (!res.ok) throw new Error(`MyMemory HTTP ${res.status}`);
    const data = await res.json();
    const translated = data?.responseData?.translatedText;
    if (!translated || /MYMEMORY WARNING/i.test(translated)) {
      throw new Error(translated || 'MyMemory returned empty response');
    }
    out.push(translated.trim());
  }
  return out.join('\n\n');
}

const LLM_SYSTEM_PROMPT =
  'You are a technical translator. Translate the following AI internal reasoning / thinking process from English into clear, natural Simplified Chinese. Preserve code identifiers, file paths, tool names, CLI commands, and technical terms inside backticks accurately. Output ONLY the Chinese translation with no extra commentary.';

function buildLlmPrompt(targetLang = 'zh-CN', isSnippet = false) {
  if (!isSnippet && targetLang !== 'en') return LLM_SYSTEM_PROMPT;
  if (targetLang === 'en') {
    return 'You are a concise technical translator. Translate the given Chinese word or phrase into natural, accurate English. Output ONLY the translated word or phrase with no quotes or extra explanation.';
  }
  return 'You are a concise technical translator. Translate the given English word or phrase into concise, natural Simplified Chinese. Output ONLY the translated Chinese word or phrase with no quotes or extra explanation.';
}

async function translateGemini(text, settings, { targetLang = 'zh-CN', isSnippet = false } = {}) {
  const apiKey = (settings.geminiApiKey || '').trim();
  if (!apiKey) throw new Error('请先在设置中填写 Gemini API Key');
  const model = (settings.geminiModel || 'gemini-2.5-flash').trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await smartFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: buildLlmPrompt(targetLang, isSnippet) }] },
      contents: [{ role: 'user', parts: [{ text }] }],
      generationConfig: { temperature: 0.2 },
    }),
    timeoutMs: 25000,
    proxyUrl: settings.proxyUrl || '',
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 160)}`);
  }
  const data = await res.json();
  const translated = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
  if (!translated) throw new Error('Gemini returned empty text');
  return translated;
}

async function translateOpenAI(text, settings, { targetLang = 'zh-CN', isSnippet = false } = {}) {
  const apiKey = (settings.openaiApiKey || '').trim();
  if (!apiKey) throw new Error('请先在设置中填写 OpenAI 兼容 API Key');
  const baseUrl = (settings.openaiBaseUrl || 'https://open.bigmodel.cn/api/paas/v4')
    .trim()
    .replace(/\/+$/, '');
  const model = (settings.openaiModel || 'glm-4-flash').trim();
  const url = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;

  const res = await smartFetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: buildLlmPrompt(targetLang, isSnippet) },
        { role: 'user', content: text },
      ],
    }),
    timeoutMs: 25000,
    proxyUrl: settings.proxyUrl || '',
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI API HTTP ${res.status}: ${errText.slice(0, 160)}`);
  }
  const data = await res.json();
  const translated = data?.choices?.[0]?.message?.content?.trim();
  if (!translated) throw new Error('OpenAI API returned empty text');
  return translated;
}

export class TranslationManager {
  constructor(dataDir) {
    this.dataDir = dataDir;
    mkdirSync(dataDir, { recursive: true });
    this.settingsPath = join(dataDir, 'settings.json');
    this.cachePath = join(dataDir, 'cache.json');
    this.settings = this._loadSettings();
    this.cache = this._loadCache();
    this.inFlight = new Map(); // cacheKey -> Promise
    this.errors = new Map(); // cacheKey -> { message, ts }
    this.queue = [];
    this.activeWorkers = 0;
    this.maxConcurrency = 2;
    this._saveTimer = null;
    this.ttsCache = new Map(); // key -> { audioDataUrl, lang, provider }
  }

  _loadSettings() {
    try {
      if (existsSync(this.settingsPath)) {
        const parsed = JSON.parse(readFileSync(this.settingsPath, 'utf8'));
        return { ...DEFAULT_SETTINGS, ...parsed };
      }
    } catch {
      // ignore
    }
    return { ...DEFAULT_SETTINGS };
  }

  _saveSettings() {
    const tmp = `${this.settingsPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.settings, null, 2), 'utf8');
    renameSync(tmp, this.settingsPath);
  }

  _loadCache() {
    try {
      if (existsSync(this.cachePath)) {
        const parsed = JSON.parse(readFileSync(this.cachePath, 'utf8'));
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {
      // ignore
    }
    return {};
  }

  _scheduleCacheSave() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      try {
        const keys = Object.keys(this.cache);
        if (keys.length > MAX_CACHE_ENTRIES) {
          keys
            .sort((a, b) => (this.cache[a]?.ts || 0) - (this.cache[b]?.ts || 0))
            .slice(0, keys.length - MAX_CACHE_ENTRIES)
            .forEach((k) => delete this.cache[k]);
        }
        const tmp = `${this.cachePath}.tmp`;
        writeFileSync(tmp, JSON.stringify(this.cache), 'utf8');
        renameSync(tmp, this.cachePath);
      } catch {
        // ignore disk flush errors
      }
    }, 600);
  }

  getSettings() {
    return { ...this.settings };
  }

  updateSettings(patch = {}) {
    const allowed = Object.keys(DEFAULT_SETTINGS);
    for (const key of allowed) {
      if (patch[key] !== undefined) {
        this.settings[key] = patch[key];
      }
    }
    this._saveSettings();
    return this.getSettings();
  }

  clearCache() {
    this.cache = {};
    this.errors.clear();
    this._scheduleCacheSave();
    return { ok: true, count: 0 };
  }

  getCacheKey(text, engine = this.settings.engine) {
    const modelTag =
      engine === 'gemini'
        ? `gemini:${this.settings.geminiModel}`
        : engine === 'openai'
          ? `openai:${this.settings.openaiModel}`
          : engine;
    return `${modelTag}::${sha256(text)}`;
  }

  /**
   * Look up translation synchronously; if missing and autoTranslate/force is enabled, schedule background translation.
   */
  getOrQueue(text, { force = false, autoTranslate = true } = {}) {
    if (isMostlyChinese(text)) {
      return { status: 'done', translated: text, provider: 'native-zh' };
    }

    const key = this.getCacheKey(text);
    if (!force && this.cache[key]) {
      return {
        status: 'done',
        translated: this.cache[key].translated,
        provider: this.cache[key].provider,
      };
    }

    if (force) {
      delete this.cache[key];
      this.errors.delete(key);
    }

    if (this.inFlight.has(key)) {
      return { status: 'translating', translated: '', provider: '' };
    }

    if (!force && !autoTranslate) {
      return { status: 'paused', translated: '', provider: '' };
    }

    const recentErr = this.errors.get(key);
    if (!force && recentErr && Date.now() - recentErr.ts < 30000) {
      return { status: 'error', translated: '', provider: '', error: recentErr.message };
    }

    this._enqueue(key, text);
    return { status: 'translating', translated: '', provider: '' };
  }

  _enqueue(key, text) {
    if (this.inFlight.has(key)) return;
    const job = { key, text, settingsSnapshot: { ...this.settings } };
    this.inFlight.set(key, true);
    this.queue.push(job);
    this._pump();
  }

  _pump() {
    while (this.activeWorkers < this.maxConcurrency && this.queue.length > 0) {
      const job = this.queue.shift();
      this.activeWorkers += 1;
      this._runJob(job).finally(() => {
        this.activeWorkers -= 1;
        this.inFlight.delete(job.key);
        this._pump();
      });
    }
  }

  async _runJob(job) {
    try {
      const result = await this.translateNow(job.text, job.settingsSnapshot);
      this.cache[job.key] = {
        translated: result.translated,
        provider: result.provider,
        ts: Date.now(),
      };
      this.errors.delete(job.key);
      this._scheduleCacheSave();
    } catch (err) {
      this.errors.set(job.key, {
        message: err instanceof Error ? err.message : String(err),
        ts: Date.now(),
      });
    }
  }

  async translateNow(text, settings = this.settings, { targetLang = 'zh-CN', isSnippet = false } = {}) {
    const engine = settings.engine || 'auto';
    const proxyUrl = settings.proxyUrl || '';

    if (engine === 'gemini') {
      return {
        translated: await translateGemini(text, settings, { targetLang, isSnippet }),
        provider: `Gemini (${settings.geminiModel})`,
      };
    }
    if (engine === 'openai') {
      return {
        translated: await translateOpenAI(text, settings, { targetLang, isSnippet }),
        provider: `API (${settings.openaiModel})`,
      };
    }
    if (engine === 'google-c5') {
      return { translated: await translateGoogleC5(text, targetLang, proxyUrl), provider: 'Google (免Key)' };
    }
    if (engine === 'google-gtx') {
      return { translated: await translateGoogleGtx(text, targetLang, proxyUrl), provider: 'Google GTX' };
    }
    if (engine === 'mymemory') {
      return { translated: await translateMyMemory(text, targetLang, proxyUrl), provider: 'MyMemory (免Key)' };
    }

    // 'auto': resilient multi-engine free fallback chain
    const attempts = [
      { name: 'Google (免Key)', fn: () => translateGoogleC5(text, targetLang, proxyUrl) },
      { name: 'Google GTX', fn: () => translateGoogleGtx(text, targetLang, proxyUrl) },
      { name: 'MyMemory (免Key)', fn: () => translateMyMemory(text, targetLang, proxyUrl) },
    ];
    const errs = [];
    for (const attempt of attempts) {
      try {
        const translated = await attempt.fn();
        return { translated, provider: attempt.name };
      } catch (err) {
        errs.push(`${attempt.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const activeProxy = resolveProxyUrl(proxyUrl);
    const proxyHint = activeProxy ? ` [代理: ${activeProxy}]` : ' [直连]';
    throw new Error(`所有免费翻译通道暂时不可用${proxyHint} (${errs.join(' | ')})`);
  }

  /**
   * Translate a short user-selected word or phrase between EN and ZH with disk cache.
   */
  async translateSnippet(rawText, requestedTarget = 'auto') {
    const text = String(rawText || '').trim();
    if (!text) throw new Error('选中的文本为空');
    const sourceIsZh = isMostlyChinese(text);
    const targetLang =
      requestedTarget === 'en' || requestedTarget === 'zh-CN'
        ? requestedTarget
        : sourceIsZh
          ? 'en'
          : 'zh-CN';
    const cacheKey = `snippet:${targetLang}:${this.getCacheKey(text)}`;
    if (this.cache[cacheKey]) {
      return {
        orig: text,
        translated: this.cache[cacheKey].translated,
        provider: this.cache[cacheKey].provider,
        fromLang: sourceIsZh ? 'zh-CN' : 'en',
        toLang: targetLang,
      };
    }
    const res = await this.translateNow(text, this.settings, {
      targetLang,
      isSnippet: true,
    });
    this.cache[cacheKey] = {
      translated: res.translated,
      provider: res.provider,
      ts: Date.now(),
    };
    this._scheduleCacheSave();
    return {
      orig: text,
      translated: res.translated,
      provider: res.provider,
      fromLang: sourceIsZh ? 'zh-CN' : 'en',
      toLang: targetLang,
    };
  }

  /**
   * Synthesize short text into an MP3 data URL using free TTS endpoints (Youdao + Google TTS).
   */
  async synthesizeTtsDataUrl(rawText, requestedLang = 'auto') {
    const text = String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, 220);
    if (!text) throw new Error('朗读文本为空');

    const lang =
      requestedLang === 'en' || requestedLang === 'zh-CN'
        ? requestedLang
        : isMostlyChinese(text)
          ? 'zh-CN'
          : 'en';

    const cacheKey = `${lang}::${text}`;
    if (this.ttsCache.has(cacheKey)) {
      return this.ttsCache.get(cacheKey);
    }

    const youdaoUrl =
      lang === 'zh-CN'
        ? `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&le=zh`
        : `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=2`;
    const googleUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(text)}`;

    const providers =
      lang === 'en'
        ? [
            { name: 'Youdao TTS', url: youdaoUrl },
            { name: 'Google TTS', url: googleUrl },
          ]
        : [
            { name: 'Google TTS', url: googleUrl },
            { name: 'Youdao TTS', url: youdaoUrl },
          ];

    const errs = [];
    for (const p of providers) {
      try {
        const res = await smartFetch(p.url, {
          headers: { 'User-Agent': USER_AGENT },
          timeoutMs: 8000,
          proxyUrl: this.settings.proxyUrl || '',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const ct = res.headers.get('content-type') || 'audio/mpeg';
        if (!ct.includes('audio') && !ct.includes('octet-stream')) {
          throw new Error(`Unexpected content-type: ${ct}`);
        }
        const buf = res.buffer;
        if (buf.length < 100) throw new Error('Empty audio payload');
        const mime = ct.includes('audio') ? ct.split(';')[0].trim() : 'audio/mpeg';
        const out = {
          audioDataUrl: `data:${mime};base64,${buf.toString('base64')}`,
          lang,
          provider: p.name,
        };
        if (this.ttsCache.size >= 120) {
          const oldestKey = this.ttsCache.keys().next().value;
          this.ttsCache.delete(oldestKey);
        }
        this.ttsCache.set(cacheKey, out);
        return out;
      } catch (err) {
        errs.push(`${p.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    throw new Error(`朗读音频获取失败 (${errs.join(' | ')})`);
  }
}
