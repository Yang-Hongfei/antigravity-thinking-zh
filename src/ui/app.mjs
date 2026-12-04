import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Thinking ZH', version: '1.0.0' }, {});

// DOM refs
const $ = (id) => document.getElementById(id);
const statusDot = $('statusDot');
const statusPill = $('statusPill');
const convSelect = $('convSelect');
const btnAutoFollow = $('btnAutoFollow');
const btnAutoTranslate = $('btnAutoTranslate');
const btnScope = $('btnScope');
const btnWordToggle = $('btnWordToggle');
const btnMode = $('btnMode');
const btnRetranslateAll = $('btnRetranslateAll');
const btnSettings = $('btnSettings');
const settingsPanel = $('settingsPanel');
const selEngine = $('selEngine');
const geminiFields = $('geminiFields');
const openaiFields = $('openaiFields');
const inpGeminiKey = $('inpGeminiKey');
const inpGeminiModel = $('inpGeminiModel');
const inpOpenaiBase = $('inpOpenaiBase');
const inpOpenaiModel = $('inpOpenaiModel');
const inpOpenaiKey = $('inpOpenaiKey');
const inpProxyUrl = $('inpProxyUrl');
const testBox = $('testBox');
const btnTest = $('btnTest');
const btnClearCache = $('btnClearCache');
const btnCancelSettings = $('btnCancelSettings');
const btnSaveSettings = $('btnSaveSettings');
const timeline = $('timeline');
const btnJumpBottom = $('btnJumpBottom');
const selActionBar = $('selActionBar');
const selTranslateBtn = $('selTranslateBtn');
const selSpeakBtn = $('selSpeakBtn');
const toastEl = $('toast');

// Local UI state
let state = {
  conversations: [],
  activeConversationId: '',
  steps: [],
  pendingCount: 0,
  settings: {
    engine: 'auto',
    displayMode: 'zh',
    autoFollow: true,
    autoTranslate: true,
    translateScope: 'latest_turn',
    wordTranslateEnabled: true,
  },
};
let selectedConvId = '';
let autoFollow = true;
let autoTranslate = true;
let translateScope = 'latest_turn';
let wordTranslateEnabled = true;
let displayMode = 'zh';
let settingsOpen = false;
let pollTimer = null;
let pollingBusy = false;
let lastRenderSig = '';
let pinnedToBottom = true;
const expandedEnSteps = new Set();
let toastTimer = null;

// Audio playback state
let activeAudio = null;
let isSpeaking = false;
let speakRequestId = 0;

// Inline word-level EN <-> ZH toggle state (persisted per conversationId in memory)
// Map<convId, Map<swapId, { id, stepIndex, field, startOffset, endOffset, orig, translated, showingTranslated, loading, fromLang, toLang }>>
const convWordSwaps = new Map();
let swapSeq = 1;
let activeSelectionCtx = null; // { kind: 'selection', convId, stepIndex, field, startOffset, endOffset, text, rect } | { kind: 'swap', convId, swapId }

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 1800);
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatThoughtHtml(text = '') {
  const paras = String(text)
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paras.length === 0) return '';
  return paras
    .map((p) => {
      const escaped = escapeHtml(p)
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\n/g, '<br/>');
      return `<p>${escaped}</p>`;
    })
    .join('');
}

function formatTime(iso = '') {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('zh-CN', { hour12: false });
  } catch {
    return '';
  }
}

function engineLabel(engine) {
  switch (engine) {
    case 'auto': return '自动免费';
    case 'google-c5': return 'Google 免Key';
    case 'google-gtx': return 'Google GTX';
    case 'mymemory': return 'MyMemory';
    case 'gemini': return 'Gemini API';
    case 'openai': return '自定义 API';
    default: return engine || '自动免费';
  }
}

function updateEngineVisibility() {
  const v = selEngine.value;
  geminiFields.style.display = v === 'gemini' ? 'flex' : 'none';
  openaiFields.style.display = v === 'openai' ? 'flex' : 'none';
}

function applyState(next) {
  if (!next || typeof next !== 'object') return;
  state = next;
  if (next.settings) {
    if (typeof next.settings.displayMode === 'string') {
      displayMode = next.settings.displayMode;
    }
    if (typeof next.settings.autoFollow === 'boolean') {
      autoFollow = next.settings.autoFollow;
    }
    if (typeof next.settings.autoTranslate === 'boolean') {
      autoTranslate = next.settings.autoTranslate;
    }
    if (typeof next.settings.translateScope === 'string') {
      translateScope = next.settings.translateScope;
    }
    if (typeof next.settings.wordTranslateEnabled === 'boolean') {
      wordTranslateEnabled = next.settings.wordTranslateEnabled;
    }
  }
  if (autoFollow && next.activeConversationId) {
    selectedConvId = next.activeConversationId;
  } else if (!selectedConvId && next.activeConversationId) {
    selectedConvId = next.activeConversationId;
  }
  renderHeader();
  renderTimeline();
}

function renderHeader() {
  const pending = state.pendingCount || 0;
  const count = (state.steps || []).length;
  statusDot.className =
    'dot' +
    (pending > 0 ? ' busy' : state.error ? ' err' : !autoTranslate ? ' paused' : '');
  statusPill.textContent =
    pending > 0
      ? `翻译中 (${pending}) · ${engineLabel(state.settings?.engine)}`
      : !autoTranslate
        ? `${count} 条思考 · 自动翻译已关`
        : `${count} 条思考 · ${engineLabel(state.settings?.engine)}`;

  btnAutoTranslate.textContent = autoTranslate ? '翻译: 开' : '翻译: 关';
  btnAutoTranslate.classList.toggle('active', autoTranslate);
  btnAutoTranslate.classList.toggle('off-state', !autoTranslate);

  btnScope.textContent = translateScope === 'all' ? '全部轮次' : '仅最新轮';
  btnScope.classList.toggle('active', translateScope === 'latest_turn');

  btnWordToggle.textContent = wordTranslateEnabled ? '划词译读: 开' : '划词译读: 关';
  btnWordToggle.classList.toggle('active', wordTranslateEnabled);
  btnWordToggle.classList.toggle('off-state', !wordTranslateEnabled);

  btnAutoFollow.classList.toggle('active', autoFollow);
  btnMode.textContent = displayMode === 'bilingual' ? '中英对照' : '仅中文';
  btnMode.classList.toggle('active', displayMode === 'bilingual');
  btnRetranslateAll.textContent =
    translateScope === 'all'
      ? (autoTranslate ? '重翻全部' : '翻译全部')
      : (autoTranslate ? '重翻本轮' : '翻译本轮');

  // Update conversation dropdown only if list changed
  const convs = state.conversations || [];
  const convSig = convs.map((c) => `${c.id}:${c.title}`).join('|') + '::' + state.activeConversationId;
  if (convSelect.dataset.sig !== convSig) {
    convSelect.dataset.sig = convSig;
    convSelect.innerHTML = convs.length
      ? convs
          .map(
            (c) =>
              `<option value="${escapeHtml(c.id)}"${c.id === state.activeConversationId ? ' selected' : ''}>${escapeHtml(c.title)}</option>`
          )
          .join('')
      : '<option value="">暂无对话</option>';
  } else if (state.activeConversationId && convSelect.value !== state.activeConversationId) {
    convSelect.value = state.activeConversationId;
  }
}

function renderTimeline() {
  const steps = state.steps || [];
  const sig = JSON.stringify({
    id: state.activeConversationId,
    mode: displayMode,
    err: state.error || '',
    exp: [...expandedEnSteps].sort(),
    steps: steps.map((s) => [s.stepIndex, s.status, s.thinkingZh?.length || 0, s.provider, s.error]),
  });

  if (sig === lastRenderSig) return;
  lastRenderSig = sig;

  const prevScrollTop = timeline.scrollTop;

  if (state.error) {
    timeline.innerHTML = `<div class="err-banner">${escapeHtml(state.error)}</div>`;
    return;
  }

  if (steps.length === 0) {
    timeline.innerHTML = `
      <div class="empty">
        <div class="empty-title">当前对话暂无思考记录</div>
        <div>在聊天框发送消息后，模型内部的英文思考会自动在此实时翻译为中文。</div>
      </div>`;
    return;
  }

  // Precompute which turns have any untranslated/paused steps
  const turnHasPaused = new Set();
  for (const s of steps) {
    if (s.status === 'paused' || s.status === 'error') turnHasPaused.add(s.turnIndex);
  }

  let html = '';
  let lastTurn = -1;
  steps.forEach((step, idx) => {
    if (step.turnIndex !== lastTurn) {
      lastTurn = step.turnIndex;
      const promptPreview = step.turnPrompt
        ? step.turnPrompt.slice(0, 70) + (step.turnPrompt.length > 70 ? '…' : '')
        : '对话轮次';
      const isLatest = step.turnIndex === state.latestTurnIndex;
      const turnBtnHtml = turnHasPaused.has(step.turnIndex)
        ? `<button class="btn turn-action" data-action="translate-turn" data-turn="${step.turnIndex}">翻译本轮</button>`
        : '';
      html += `
        <div class="turn-divider">
          <span class="turn-num">第 ${step.turnIndex} 轮${isLatest ? ' · 最新' : ''}</span>
          <span class="turn-text" title="${escapeHtml(step.turnPrompt || '')}">${escapeHtml(promptPreview)}</span>
          ${turnBtnHtml}
        </div>`;
    }

    const showEn =
      displayMode === 'bilingual' ||
      expandedEnSteps.has(step.stepIndex) ||
      step.status === 'error' ||
      step.status === 'paused';

    let bodyHtml = '';
    if (step.status === 'done') {
      bodyHtml = `<div class="thought-zh" data-step="${step.stepIndex}" data-field="zh">${formatThoughtHtml(step.thinkingZh)}</div>`;
    } else if (step.status === 'translating') {
      bodyHtml = `
        <div class="translating-bar"><span class="spinner"></span>正在翻译思考过程…</div>
        <div class="thought-en" data-step="${step.stepIndex}" data-field="en">${escapeHtml(step.thinkingEn)}</div>`;
    } else if (step.status === 'paused') {
      bodyHtml = '';
    } else {
      bodyHtml = `
        <div class="err-banner">翻译失败：${escapeHtml(step.error || '未知错误')}（可点击右上角「重翻」或切换引擎）</div>`;
    }

    const toolsHtml =
      step.toolCalls && step.toolCalls.length
        ? `<div class="tool-chips">${step.toolCalls
            .map((t) => `<span class="chip">⚙ ${escapeHtml(t)}</span>`)
            .join('')}</div>`
        : '';

    const timeStr = formatTime(step.createdAt);
    const providerHtml = step.provider
      ? `<span class="provider-tag">${escapeHtml(step.provider)}</span>`
      : step.status === 'paused'
        ? `<span class="paused-tag">未翻译</span>`
        : '';

    const retranslateLabel = step.status === 'paused' ? '翻译' : '重翻';

    html += `
      <article class="card" data-step="${step.stepIndex}">
        <div class="card-head">
          <div class="card-meta">
            <span class="step-badge">#${idx + 1}</span>
            ${timeStr ? `<span>${escapeHtml(timeStr)}</span>` : ''}
            ${providerHtml}
          </div>
          <div class="card-tools">
            ${
              displayMode === 'zh' && step.status === 'done'
                ? `<button class="btn ghost" data-action="toggle-en" data-step="${step.stepIndex}">${expandedEnSteps.has(step.stepIndex) ? '收起原文' : '原文'}</button>`
                : ''
            }
            <button class="btn ghost" data-action="copy" data-step="${step.stepIndex}">复制</button>
            <button class="btn ghost" data-action="retranslate" data-step="${step.stepIndex}">${retranslateLabel}</button>
          </div>
        </div>
        ${bodyHtml}
        ${step.status !== 'translating' ? `<div class="thought-en${showEn ? '' : ' hidden'}" data-step="${step.stepIndex}" data-field="en">${escapeHtml(step.thinkingEn)}</div>` : ''}
        ${toolsHtml}
      </article>`;
  });

  timeline.innerHTML = html;
  reapplyAllWordSwaps();

  if (pinnedToBottom) {
    requestAnimationFrame(() => {
      timeline.scrollTop = timeline.scrollHeight;
      repositionActiveSelBtn();
    });
  } else {
    timeline.scrollTop = prevScrollTop;
    repositionActiveSelBtn();
  }
}

// ============================================================================
// Inline Word Selection & EN <-> ZH Toggle
// ============================================================================

function getConvSwapsMap(convId = state.activeConversationId) {
  if (!convId) return null;
  if (!convWordSwaps.has(convId)) convWordSwaps.set(convId, new Map());
  return convWordSwaps.get(convId);
}

function getOriginalOffset(container, targetNode, targetOffset) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let total = 0;
  let node = walker.nextNode();
  while (node) {
    const swapEl = node.parentElement?.closest?.('.word-swap');
    const origLen = swapEl ? Number(swapEl.dataset.origLen || swapEl.dataset.orig?.length || 0) : node.nodeValue.length;
    if (node === targetNode) {
      if (swapEl) {
        return total + Math.min(targetOffset, origLen);
      }
      return total + targetOffset;
    }
    total += origLen;
    node = walker.nextNode();
  }
  return total;
}

function resolveOffsetInRawContainer(container, targetOffset) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let total = 0;
  let node = walker.nextNode();
  while (node) {
    const len = node.nodeValue.length;
    if (targetOffset <= total + len) {
      return { node, offset: targetOffset - total };
    }
    total += len;
    node = walker.nextNode();
  }
  return null;
}

function getSwapButtonLabel(swap) {
  if (swap.loading) return '译 翻译中…';
  if (swap.showingTranslated) {
    return swap.fromLang === 'zh-CN' ? '译 切中文' : '译 切英文';
  }
  return swap.toLang === 'en' ? '译 译英文' : '译 译中文';
}

function updateSwapSpanElement(span, swap) {
  const display = swap.showingTranslated && swap.translated ? swap.translated : swap.orig;
  span.textContent = display;
  span.classList.toggle('is-translated', Boolean(swap.showingTranslated && swap.translated));
  span.classList.toggle('is-loading', Boolean(swap.loading));
  span.classList.toggle(
    'is-active',
    Boolean(activeSelectionCtx?.kind === 'swap' && activeSelectionCtx.swapId === swap.id)
  );
  span.title = swap.translated
    ? `原文: ${swap.orig} ｜ 译文: ${swap.translated}（点击切换中英文）`
    : `正在翻译: ${swap.orig}`;
}

function applySwapsToContainer(container, stepIndex, field) {
  const swapsMap = getConvSwapsMap();
  if (!swapsMap || swapsMap.size === 0) return;

  const list = [...swapsMap.values()]
    .filter((s) => s.stepIndex === stepIndex && s.field === field)
    .sort((a, b) => b.startOffset - a.startOffset);

  if (list.length === 0) return;

  for (const swap of list) {
    const startPos = resolveOffsetInRawContainer(container, swap.startOffset);
    const endPos = resolveOffsetInRawContainer(container, swap.endOffset);
    if (!startPos || !endPos) continue;
    try {
      const range = document.createRange();
      range.setStart(startPos.node, startPos.offset);
      range.setEnd(endPos.node, endPos.offset);
      if (range.toString().trim() !== swap.orig.trim()) continue;

      const span = document.createElement('span');
      span.className = 'word-swap';
      span.dataset.swapId = swap.id;
      span.dataset.orig = swap.orig;
      span.dataset.origLen = String(swap.orig.length);
      updateSwapSpanElement(span, swap);

      range.deleteContents();
      range.insertNode(span);
    } catch {
      // skip if DOM structure changed across boundaries
    }
  }
}

function reapplyAllWordSwaps() {
  const swapsMap = getConvSwapsMap();
  if (!swapsMap || swapsMap.size === 0) return;
  const targets = new Set([...swapsMap.values()].map((s) => `${s.stepIndex}:${s.field}`));
  for (const key of targets) {
    const [stepStr, field] = key.split(':');
    const container = timeline.querySelector(
      `[data-step="${stepStr}"][data-field="${field}"]`
    );
    if (container) {
      applySwapsToContainer(container, Number(stepStr), field);
    }
  }
}

function stopSpeaking() {
  speakRequestId += 1;
  isSpeaking = false;
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.currentTime = 0;
    } catch {
      // ignore
    }
    activeAudio = null;
  }
  try {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  } catch {
    // ignore
  }
  selSpeakBtn.textContent = '🔊 朗读';
  selSpeakBtn.classList.remove('loading', 'speaking');
}

function getActiveSpeakText() {
  if (!activeSelectionCtx) return '';
  if (activeSelectionCtx.kind === 'swap') {
    const swapsMap = getConvSwapsMap(activeSelectionCtx.convId);
    const swap = swapsMap?.get(activeSelectionCtx.swapId);
    if (!swap) return '';
    return swap.showingTranslated && swap.translated ? swap.translated : swap.orig;
  }
  return activeSelectionCtx.text || '';
}

function speakWithWebSpeechFallback(text) {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      reject(new Error('当前环境不支持浏览器语音合成'));
      return;
    }
    const u = new SpeechSynthesisUtterance(text);
    const isZh = /[\u4e00-\u9fff]/.test(text);
    u.lang = isZh ? 'zh-CN' : 'en-US';
    u.onend = () => resolve();
    u.onerror = (e) => reject(new Error(e?.error || 'speechSynthesis error'));
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  });
}

async function handleSelSpeakClick() {
  if (isSpeaking) {
    stopSpeaking();
    return;
  }
  const text = getActiveSpeakText().trim();
  if (!text) return;

  const myReq = ++speakRequestId;
  isSpeaking = true;
  selSpeakBtn.textContent = '⏳ 准备…';
  selSpeakBtn.classList.add('loading');

  try {
    const res = await app.callServerTool({
      name: 'app_tts_audio',
      arguments: { text, lang: 'auto' },
    });
    if (myReq !== speakRequestId) return;

    const d = res?.structuredContent;
    if (d?.ok && d.audioDataUrl) {
      const audio = new Audio(d.audioDataUrl);
      activeAudio = audio;
      selSpeakBtn.classList.remove('loading');
      selSpeakBtn.classList.add('speaking');
      selSpeakBtn.textContent = '⏹ 停止';
      audio.onended = () => {
        if (myReq === speakRequestId) stopSpeaking();
      };
      audio.onerror = async () => {
        if (myReq !== speakRequestId) return;
        try {
          await speakWithWebSpeechFallback(text);
        } catch {
          showToast('朗读播放失败');
        } finally {
          if (myReq === speakRequestId) stopSpeaking();
        }
      };
      await audio.play();
      return;
    }

    // Fallback to browser Web Speech API
    selSpeakBtn.classList.remove('loading');
    selSpeakBtn.classList.add('speaking');
    selSpeakBtn.textContent = '⏹ 停止';
    await speakWithWebSpeechFallback(text);
    if (myReq === speakRequestId) stopSpeaking();
  } catch {
    if (myReq !== speakRequestId) return;
    try {
      selSpeakBtn.classList.remove('loading');
      selSpeakBtn.classList.add('speaking');
      selSpeakBtn.textContent = '⏹ 停止';
      await speakWithWebSpeechFallback(text);
      if (myReq === speakRequestId) stopSpeaking();
    } catch {
      stopSpeaking();
      showToast('朗读暂时不可用');
    }
  }
}

function hideSelBtn() {
  stopSpeaking();
  selActionBar.classList.remove('show');
  selTranslateBtn.classList.remove('loading');
  activeSelectionCtx = null;
  timeline.querySelectorAll('.word-swap.is-active').forEach((el) => el.classList.remove('is-active'));
}

function positionSelBtnAtRect(rect, label, isLoading = false) {
  if (!wordTranslateEnabled) {
    selActionBar.classList.remove('show');
    return;
  }
  if (!rect || (rect.width === 0 && rect.height === 0)) {
    selActionBar.classList.remove('show');
    return;
  }
  const tlRect = timeline.getBoundingClientRect();
  if (rect.bottom < tlRect.top || rect.top > tlRect.bottom) {
    selActionBar.classList.remove('show');
    return;
  }
  selTranslateBtn.textContent = label;
  selTranslateBtn.classList.toggle('loading', isLoading);
  selActionBar.classList.add('show');

  const barW = selActionBar.offsetWidth || 124;
  const barH = selActionBar.offsetHeight || 26;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // Position at the top-right corner of the blue selection / word
  let left = rect.right - 8;
  if (left + barW > vw - 6) left = Math.max(6, vw - barW - 6);
  if (left < 6) left = 6;

  let top = rect.top - barH - 4;
  if (top < 6) top = Math.min(vh - barH - 6, rect.bottom + 4);

  selActionBar.style.left = `${Math.round(left)}px`;
  selActionBar.style.top = `${Math.round(top)}px`;
}

function repositionActiveSelBtn() {
  if (!activeSelectionCtx) return;
  if (activeSelectionCtx.kind === 'swap') {
    const swapsMap = getConvSwapsMap(activeSelectionCtx.convId);
    const swap = swapsMap?.get(activeSelectionCtx.swapId);
    const span = timeline.querySelector(`.word-swap[data-swap-id="${activeSelectionCtx.swapId}"]`);
    if (!swap || !span) {
      hideSelBtn();
      return;
    }
    const rects = span.getClientRects();
    const rect = rects[0] || span.getBoundingClientRect();
    positionSelBtnAtRect(rect, getSwapButtonLabel(swap), swap.loading);
    return;
  }
  if (activeSelectionCtx.kind === 'selection') {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      hideSelBtn();
      return;
    }
    const range = sel.getRangeAt(0);
    const rects = range.getClientRects();
    const rect = rects[0] || range.getBoundingClientRect();
    positionSelBtnAtRect(rect, '译 翻译', false);
  }
}

function inspectTextSelection() {
  if (!wordTranslateEnabled) {
    if (activeSelectionCtx) hideSelBtn();
    return;
  }
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
    if (activeSelectionCtx?.kind === 'selection') {
      hideSelBtn();
    }
    return;
  }

  const range = sel.getRangeAt(0);
  const rawText = range.toString();
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.length > 300) {
    if (activeSelectionCtx?.kind === 'selection') hideSelBtn();
    return;
  }

  const startEl =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? range.startContainer
      : range.startContainer.parentElement;
  const endEl =
    range.endContainer.nodeType === Node.ELEMENT_NODE
      ? range.endContainer
      : range.endContainer.parentElement;

  const startBox = startEl?.closest?.('.thought-en, .thought-zh');
  const endBox = endEl?.closest?.('.thought-en, .thought-zh');
  if (!startBox || startBox !== endBox) {
    if (activeSelectionCtx?.kind === 'selection') hideSelBtn();
    return;
  }

  // If user selected inside an already-swapped word, bind directly to that swap
  const existingSwapEl = startEl?.closest?.('.word-swap');
  if (existingSwapEl && existingSwapEl === endEl?.closest?.('.word-swap')) {
    const swapId = existingSwapEl.dataset.swapId;
    const swapsMap = getConvSwapsMap();
    const swap = swapsMap?.get(swapId);
    if (swap) {
      timeline.querySelectorAll('.word-swap.is-active').forEach((el) => el.classList.remove('is-active'));
      existingSwapEl.classList.add('is-active');
      activeSelectionCtx = { kind: 'swap', convId: state.activeConversationId, swapId };
      const rects = existingSwapEl.getClientRects();
      positionSelBtnAtRect(rects[0] || existingSwapEl.getBoundingClientRect(), getSwapButtonLabel(swap), swap.loading);
      return;
    }
  }

  const stepIndex = Number(startBox.dataset.step);
  const field = startBox.dataset.field;
  if (Number.isNaN(stepIndex) || !field) return;

  const leadingWs = rawText.length - rawText.trimStart().length;
  const trailingWs = rawText.length - rawText.trimEnd().length;
  const rawStart = getOriginalOffset(startBox, range.startContainer, range.startOffset);
  const rawEnd = getOriginalOffset(startBox, range.endContainer, range.endOffset);
  const startOffset = Math.min(rawStart, rawEnd) + leadingWs;
  const endOffset = Math.max(rawStart, rawEnd) - trailingWs;
  if (endOffset <= startOffset) return;

  const rects = range.getClientRects();
  const rect = rects[0] || range.getBoundingClientRect();

  timeline.querySelectorAll('.word-swap.is-active').forEach((el) => el.classList.remove('is-active'));
  activeSelectionCtx = {
    kind: 'selection',
    convId: state.activeConversationId,
    stepIndex,
    field,
    startOffset,
    endOffset,
    text: trimmed,
  };
  positionSelBtnAtRect(rect, '译 翻译', false);
}

function toggleSwapById(convId, swapId) {
  const swapsMap = getConvSwapsMap(convId);
  const swap = swapsMap?.get(swapId);
  if (!swap || swap.loading) return;

  swap.showingTranslated = !swap.showingTranslated;
  timeline.querySelectorAll('.word-swap.is-active').forEach((el) => el.classList.remove('is-active'));
  activeSelectionCtx = { kind: 'swap', convId, swapId };

  const span = timeline.querySelector(`.word-swap[data-swap-id="${swapId}"]`);
  if (span) {
    updateSwapSpanElement(span, swap);
    const rects = span.getClientRects();
    positionSelBtnAtRect(rects[0] || span.getBoundingClientRect(), getSwapButtonLabel(swap), false);
  }
}

async function handleSelTranslateClick() {
  if (!activeSelectionCtx) return;

  if (activeSelectionCtx.kind === 'swap') {
    toggleSwapById(activeSelectionCtx.convId, activeSelectionCtx.swapId);
    return;
  }

  const ctx = activeSelectionCtx;
  const swapsMap = getConvSwapsMap(ctx.convId);
  if (!swapsMap) return;

  // Check if overlapping an existing swap in the same block
  for (const existing of swapsMap.values()) {
    if (
      existing.stepIndex === ctx.stepIndex &&
      existing.field === ctx.field &&
      Math.max(existing.startOffset, ctx.startOffset) < Math.min(existing.endOffset, ctx.endOffset)
    ) {
      window.getSelection()?.removeAllRanges();
      toggleSwapById(ctx.convId, existing.id);
      return;
    }
  }

  const swapId = `sw_${swapSeq++}`;
  const swap = {
    id: swapId,
    stepIndex: ctx.stepIndex,
    field: ctx.field,
    startOffset: ctx.startOffset,
    endOffset: ctx.endOffset,
    orig: ctx.text,
    translated: '',
    showingTranslated: false,
    loading: true,
    fromLang: 'en',
    toLang: 'zh-CN',
  };
  swapsMap.set(swapId, swap);
  activeSelectionCtx = { kind: 'swap', convId: ctx.convId, swapId };

  window.getSelection()?.removeAllRanges();

  // Re-render current card cleanly so the span is inserted at exact offsets
  lastRenderSig = '';
  renderTimeline();

  try {
    const res = await app.callServerTool({
      name: 'app_translate_snippet',
      arguments: { text: swap.orig, targetLang: 'auto' },
    });
    const d = res?.structuredContent;
    if (d?.ok && d.translated) {
      swap.translated = d.translated;
      swap.fromLang = d.fromLang || 'en';
      swap.toLang = d.toLang || 'zh-CN';
      swap.showingTranslated = true;
      swap.loading = false;
      const span = timeline.querySelector(`.word-swap[data-swap-id="${swapId}"]`);
      if (span) {
        updateSwapSpanElement(span, swap);
        const rects = span.getClientRects();
        positionSelBtnAtRect(rects[0] || span.getBoundingClientRect(), getSwapButtonLabel(swap), false);
      }
    } else {
      swapsMap.delete(swapId);
      hideSelBtn();
      lastRenderSig = '';
      renderTimeline();
      showToast(`翻译失败：${d?.error || '未知错误'}`);
    }
  } catch (err) {
    swapsMap.delete(swapId);
    hideSelBtn();
    lastRenderSig = '';
    renderTimeline();
    showToast(`翻译异常：${err?.message || err}`);
  }
}

// Keep text selection intact while clicking floating toolbar buttons
selActionBar.addEventListener('mousedown', (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
});
selTranslateBtn.addEventListener('click', (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  handleSelTranslateClick();
});
selSpeakBtn.addEventListener('click', (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  handleSelSpeakClick();
});

timeline.addEventListener('mouseup', () => {
  requestAnimationFrame(inspectTextSelection);
});
timeline.addEventListener('keyup', () => {
  requestAnimationFrame(inspectTextSelection);
});
document.addEventListener('selectionchange', () => {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) {
    if (activeSelectionCtx?.kind === 'selection') hideSelBtn();
  }
});
document.addEventListener('mousedown', (ev) => {
  if (ev.target.closest('#selActionBar') || ev.target.closest('.word-swap')) return;
  if (activeSelectionCtx) hideSelBtn();
});
window.addEventListener('resize', repositionActiveSelBtn);

// Scroll tracking
timeline.addEventListener('scroll', () => {
  const gap = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight;
  pinnedToBottom = gap < 48;
  btnJumpBottom.classList.toggle('show', !pinnedToBottom && (state.steps?.length || 0) > 0);
  repositionActiveSelBtn();
});

btnJumpBottom.addEventListener('click', () => {
  pinnedToBottom = true;
  timeline.scrollTop = timeline.scrollHeight;
  btnJumpBottom.classList.remove('show');
});

// Delegated card actions
timeline.addEventListener('click', async (ev) => {
  const swapEl = ev.target.closest('.word-swap');
  if (swapEl) {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      ev.stopPropagation();
      toggleSwapById(state.activeConversationId, swapEl.dataset.swapId);
      return;
    }
  }

  const btn = ev.target.closest('button[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;

  if (action === 'translate-turn') {
    const turnIndex = Number(btn.dataset.turn);
    if (Number.isNaN(turnIndex)) return;
    btn.disabled = true;
    try {
      const res = await app.callServerTool({
        name: 'app_retranslate',
        arguments: { conversationId: state.activeConversationId, turnIndex },
      });
      if (res?.structuredContent) applyState(res.structuredContent);
      showToast(`正在翻译第 ${turnIndex} 轮思考…`);
      schedulePoll(500);
    } finally {
      btn.disabled = false;
    }
    return;
  }

  const stepIndex = Number(btn.dataset.step);
  const step = (state.steps || []).find((s) => s.stepIndex === stepIndex);
  if (!step) return;

  if (action === 'toggle-en') {
    if (expandedEnSteps.has(stepIndex)) expandedEnSteps.delete(stepIndex);
    else expandedEnSteps.add(stepIndex);
    renderTimeline();
  } else if (action === 'copy') {
    const txt = step.thinkingZh || step.thinkingEn || '';
    try {
      await navigator.clipboard.writeText(txt);
      showToast('已复制中文思考');
    } catch {
      showToast('复制失败');
    }
  } else if (action === 'retranslate') {
    btn.disabled = true;
    try {
      const res = await app.callServerTool({
        name: 'app_retranslate',
        arguments: { conversationId: state.activeConversationId, stepIndex },
      });
      if (res?.structuredContent) applyState(res.structuredContent);
      showToast('已加入重新翻译队列');
      schedulePoll(500);
    } finally {
      btn.disabled = false;
    }
  }
});

// Header controls
convSelect.addEventListener('change', async () => {
  selectedConvId = convSelect.value;
  autoFollow = false;
  pinnedToBottom = true;
  expandedEnSteps.clear();
  await app.callServerTool({ name: 'app_save_settings', arguments: { autoFollow: false } }).catch(() => {});
  await pollOnce();
});

btnAutoFollow.addEventListener('click', async () => {
  autoFollow = !autoFollow;
  btnAutoFollow.classList.toggle('active', autoFollow);
  await app.callServerTool({ name: 'app_save_settings', arguments: { autoFollow } }).catch(() => {});
  if (autoFollow) {
    pinnedToBottom = true;
    await pollOnce();
    showToast('已开启自动跟随最新对话');
  } else {
    showToast('已锁定当前对话');
  }
});

btnAutoTranslate.addEventListener('click', async () => {
  autoTranslate = !autoTranslate;
  renderHeader();
  await app.callServerTool({ name: 'app_save_settings', arguments: { autoTranslate } }).catch(() => {});
  lastRenderSig = '';
  await pollOnce();
  if (autoTranslate) schedulePoll(400);
  showToast(autoTranslate ? '已开启自动翻译思考过程' : '已关闭自动翻译（按需手动开启）');
});

btnScope.addEventListener('click', async () => {
  translateScope = translateScope === 'latest_turn' ? 'all' : 'latest_turn';
  renderHeader();
  await app
    .callServerTool({ name: 'app_save_settings', arguments: { translateScope } })
    .catch(() => {});
  lastRenderSig = '';
  await pollOnce();
  if (autoTranslate) schedulePoll(400);
  showToast(translateScope === 'latest_turn' ? '已切换：仅自动翻译最新一轮对话' : '已切换：自动翻译全部轮次');
});

btnWordToggle.addEventListener('click', async () => {
  wordTranslateEnabled = !wordTranslateEnabled;
  if (!wordTranslateEnabled) hideSelBtn();
  renderHeader();
  await app
    .callServerTool({ name: 'app_save_settings', arguments: { wordTranslateEnabled } })
    .catch(() => {});
  showToast(wordTranslateEnabled ? '已开启划词翻译与朗读' : '已关闭划词翻译与朗读');
});

btnMode.addEventListener('click', async () => {
  displayMode = displayMode === 'zh' ? 'bilingual' : 'zh';
  renderHeader();
  renderTimeline();
  await app.callServerTool({ name: 'app_save_settings', arguments: { displayMode } }).catch(() => {});
});

btnRetranslateAll.addEventListener('click', async () => {
  if (!state.activeConversationId) return;
  btnRetranslateAll.disabled = true;
  try {
    const res = await app.callServerTool({
      name: 'app_retranslate',
      arguments: { conversationId: state.activeConversationId },
    });
    if (res?.structuredContent) applyState(res.structuredContent);
    showToast(translateScope === 'all' ? '正在重翻全部思考…' : '正在重翻最新一轮思考…');
    schedulePoll(500);
  } finally {
    btnRetranslateAll.disabled = false;
  }
});

// Settings drawer
async function openSettings() {
  settingsOpen = true;
  settingsPanel.classList.add('open');
  btnSettings.classList.add('active');
  testBox.className = 'test-box';
  testBox.textContent = '';
  try {
    const res = await app.callServerTool({ name: 'app_get_settings', arguments: {} });
    const s = res?.structuredContent?.settings;
    if (s) {
      selEngine.value = s.engine || 'auto';
      inpGeminiKey.value = s.geminiApiKey || '';
      inpGeminiModel.value = s.geminiModel || 'gemini-2.5-flash';
      inpOpenaiBase.value = s.openaiBaseUrl || 'https://open.bigmodel.cn/api/paas/v4';
      inpOpenaiModel.value = s.openaiModel || 'glm-4-flash';
      inpOpenaiKey.value = s.openaiApiKey || '';
      inpProxyUrl.value = s.proxyUrl || '';
      updateEngineVisibility();
    }
  } catch {
    // ignore
  }
}

function closeSettings() {
  settingsOpen = false;
  settingsPanel.classList.remove('open');
  btnSettings.classList.remove('active');
  schedulePoll(300);
}

btnSettings.addEventListener('click', () => {
  if (settingsOpen) closeSettings();
  else openSettings();
});
btnCancelSettings.addEventListener('click', closeSettings);
selEngine.addEventListener('change', updateEngineVisibility);

// OpenAI presets
const PRESETS = {
  zhipu: { base: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  deepseek: { base: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  siliconflow: { base: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
  groq: { base: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
};

settingsPanel.addEventListener('click', (ev) => {
  const pBtn = ev.target.closest('button[data-preset]');
  if (!pBtn) return;
  const preset = PRESETS[pBtn.dataset.preset];
  if (!preset) return;
  inpOpenaiBase.value = preset.base;
  inpOpenaiModel.value = preset.model;
  showToast(`已填入 ${pBtn.textContent} 配置`);
});

function collectSettingsForm() {
  return {
    engine: selEngine.value,
    proxyUrl: inpProxyUrl.value.trim(),
    geminiApiKey: inpGeminiKey.value.trim(),
    geminiModel: inpGeminiModel.value.trim() || 'gemini-2.5-flash',
    openaiBaseUrl: inpOpenaiBase.value.trim() || 'https://open.bigmodel.cn/api/paas/v4',
    openaiModel: inpOpenaiModel.value.trim() || 'glm-4-flash',
    openaiApiKey: inpOpenaiKey.value.trim(),
  };
}

btnTest.addEventListener('click', async () => {
  btnTest.disabled = true;
  testBox.className = 'test-box';
  testBox.style.display = 'block';
  testBox.textContent = '正在测试翻译…';
  try {
    const res = await app.callServerTool({
      name: 'app_test_translation',
      arguments: collectSettingsForm(),
    });
    const d = res?.structuredContent;
    if (d?.ok) {
      testBox.className = 'test-box ok';
      testBox.textContent = `✓ 成功（${d.provider}，${d.latencyMs}ms）：${d.translated}`;
    } else {
      testBox.className = 'test-box err';
      testBox.textContent = `✗ 失败：${d?.error || '未知错误'}`;
    }
  } catch (err) {
    testBox.className = 'test-box err';
    testBox.textContent = `✗ 调用异常：${err?.message || err}`;
  } finally {
    btnTest.disabled = false;
  }
});

btnSaveSettings.addEventListener('click', async () => {
  btnSaveSettings.disabled = true;
  try {
    await app.callServerTool({
      name: 'app_save_settings',
      arguments: collectSettingsForm(),
    });
    showToast('设置已保存');
    closeSettings();
    await pollOnce();
  } catch (err) {
    showToast('保存失败: ' + (err?.message || err));
  } finally {
    btnSaveSettings.disabled = false;
  }
});

btnClearCache.addEventListener('click', async () => {
  await app.callServerTool({ name: 'app_clear_cache', arguments: {} }).catch(() => {});
  showToast('已清空本地翻译缓存');
  lastRenderSig = '';
});

// Polling loop
async function pollOnce() {
  if (pollingBusy) return;
  pollingBusy = true;
  try {
    const res = await app.callServerTool({
      name: 'app_get_state',
      arguments: {
        conversationId: autoFollow ? '' : selectedConvId,
        autoFollow,
      },
    });
    if (res?.structuredContent) {
      applyState(res.structuredContent);
    }
  } catch {
    // keep current view on transient poll error
  } finally {
    pollingBusy = false;
  }
}

function schedulePoll(delayMs) {
  clearTimeout(pollTimer);
  if (settingsOpen || document.hidden) return;
  const delay = typeof delayMs === 'number' ? delayMs : (state.pendingCount > 0 ? 1000 : 2200);
  pollTimer = setTimeout(async () => {
    await pollOnce();
    schedulePoll();
  }, delay);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !settingsOpen) {
    pollOnce().then(() => schedulePoll());
  } else {
    clearTimeout(pollTimer);
  }
});

// Register MCP App handlers BEFORE connect()
app.ontoolinput = () => {
  statusPill.textContent = '加载中…';
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applyState(result.structuredContent);
    schedulePoll();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

// Boot
async function boot() {
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    await pollOnce();
    schedulePoll();
  } catch (err) {
    statusDot.className = 'dot err';
    statusPill.textContent = '连接失败';
    timeline.innerHTML = `<div class="err-banner">MCP App 初始化失败：${escapeHtml(err?.message || err)}</div>`;
  }
}

boot();
