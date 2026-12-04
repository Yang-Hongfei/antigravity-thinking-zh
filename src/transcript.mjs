import { existsSync, readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

/**
 * Resolve all candidate Antigravity brain directories on this machine.
 */
export function resolveBrainDirs(env = process.env) {
  const dirs = [];
  if (env.ANTIGRAVITY_BRAIN_DIR && existsSync(env.ANTIGRAVITY_BRAIN_DIR)) {
    dirs.push(env.ANTIGRAVITY_BRAIN_DIR);
  }
  const geminiBase = env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini');
  const candidates = [
    join(geminiBase, 'antigravity', 'brain'),
    join(geminiBase, 'antigravity-ide', 'brain'),
    join(geminiBase, 'antigravity-cli', 'brain'),
  ];
  for (const dir of candidates) {
    if (existsSync(dir) && !dirs.includes(dir)) {
      dirs.push(dir);
    }
  }
  return dirs;
}

/**
 * Extract readable user prompt text from raw USER_INPUT content.
 */
export function extractUserRequestText(rawContent = '') {
  if (!rawContent || typeof rawContent !== 'string') return '';
  const match = rawContent.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const text = (match ? match[1] : rawContent).trim();
  return text.replace(/\s+/g, ' ').trim();
}

function readFirstLine(filePath, maxBytes = 16384) {
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0);
    if (bytesRead <= 0) return '';
    const text = buf.subarray(0, bytesRead).toString('utf8');
    const nl = text.indexOf('\n');
    return nl >= 0 ? text.slice(0, nl) : text;
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

const titleCache = new Map();

function getConversationTitle(convId, transcriptPath) {
  if (titleCache.has(convId)) return titleCache.get(convId);
  let title = convId.slice(0, 8);
  const firstLine = readFirstLine(transcriptPath);
  if (firstLine) {
    try {
      const obj = JSON.parse(firstLine);
      if (obj?.content) {
        const prompt = extractUserRequestText(obj.content);
        if (prompt) {
          title = prompt.length > 42 ? `${prompt.slice(0, 42)}…` : prompt;
        }
      }
    } catch {
      // ignore malformed first line
    }
  }
  titleCache.set(convId, title);
  return title;
}

/**
 * Scan recent conversations ordered by transcript.jsonl mtime descending.
 */
export function listConversations(limit = 30) {
  const brainDirs = resolveBrainDirs();
  const seen = new Set();
  const items = [];

  for (const brainDir of brainDirs) {
    let entries;
    try {
      entries = readdirSync(brainDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const convId = entry.name;
      if (seen.has(convId)) continue;
      const transcriptPath = join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      if (!existsSync(transcriptPath)) continue;
      try {
        const st = statSync(transcriptPath);
        if (st.size === 0) continue;
        seen.add(convId);
        items.push({
          id: convId,
          title: getConversationTitle(convId, transcriptPath),
          mtimeMs: st.mtimeMs,
          transcriptPath,
        });
      } catch {
        // ignore inaccessible files
      }
    }
  }

  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return items.slice(0, limit);
}

/**
 * Parse a conversation's transcript.jsonl and extract all thinking steps grouped by user turn.
 */
export function readConversationThinking(transcriptPath) {
  const st = statSync(transcriptPath);
  const raw = readFileSync(transcriptPath, 'utf8');
  const lines = raw.split(/\r?\n/);

  let fullLinesMap = null;
  const loadFullLine = (stepIndex) => {
    if (fullLinesMap === null) {
      fullLinesMap = new Map();
      const fullPath = join(dirname(transcriptPath), 'transcript_full.jsonl');
      if (existsSync(fullPath)) {
        try {
          const fullRaw = readFileSync(fullPath, 'utf8');
          for (const ln of fullRaw.split(/\r?\n/)) {
            if (!ln.trim()) continue;
            try {
              const parsed = JSON.parse(ln);
              if (parsed && typeof parsed.step_index === 'number') {
                fullLinesMap.set(parsed.step_index, parsed);
              }
            } catch {
              // skip partial trailing line while being written
            }
          }
        } catch {
          // ignore
        }
      }
    }
    return fullLinesMap.get(stepIndex);
  };

  let turnIndex = 0;
  let currentPrompt = '';
  const steps = [];

  for (const line of lines) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      // file might be mid-write on last line
      continue;
    }

    if (entry.type === 'USER_INPUT') {
      turnIndex += 1;
      currentPrompt = extractUserRequestText(entry.content || '');
      continue;
    }

    let thinking = typeof entry.thinking === 'string' ? entry.thinking : '';
    if (
      Array.isArray(entry.truncated_fields) &&
      entry.truncated_fields.includes('thinking') &&
      typeof entry.step_index === 'number'
    ) {
      const fullEntry = loadFullLine(entry.step_index);
      if (fullEntry && typeof fullEntry.thinking === 'string') {
        thinking = fullEntry.thinking;
      }
    }

    thinking = thinking.trim();
    if (!thinking) continue;

    const toolCalls = Array.isArray(entry.tool_calls)
      ? entry.tool_calls.map((tc) => tc?.name).filter(Boolean)
      : [];

    steps.push({
      stepIndex: entry.step_index ?? steps.length,
      turnIndex: turnIndex || 1,
      turnPrompt: currentPrompt,
      createdAt: entry.created_at || '',
      model: entry.model || '',
      thinking,
      toolCalls,
      hasFinalResponse: Boolean(entry.content && String(entry.content).trim()),
    });
  }

  const convId = basename(dirname(dirname(dirname(transcriptPath))));
  return {
    conversationId: convId,
    title: getConversationTitle(convId, transcriptPath),
    updatedAtMs: st.mtimeMs,
    turnsCount: turnIndex,
    steps,
  };
}
