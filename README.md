# Antigravity 中文思考过程插件 (`thinking-zh`)

一款面向 **Google Antigravity** 的官方规范 MCP App 侧边栏插件：让模型内部始终保持 **100% 原生英文推理（零上下文污染）**，同时在右侧辅助面板实时将模型的思考过程翻译为简体中文展示。

## 核心特性

- **内部英文 + 展示中文（0 上下文污染）**：直接读取本地对话 `transcript.jsonl` / `transcript_full.jsonl` 的 `thinking` 字段，所有轮询、翻译、朗读与设置工具均设置为 `visibility: ["app"]`，模型完全不可见，不消耗额外上下文 Token。
- **开箱即用，零费用、零本地算力**：
  - 默认内置免 Key 免费翻译链（Google 免 Key 优先 → Google GTX → MyMemory 自动降级兜底），并带本地持久化缓存（同段思考仅翻译一次）。
  - 面板「⚙ 设置」中支持按需切换至免费大模型 API（Google AI Studio Gemini 免费层，或智谱 GLM-4-Flash / DeepSeek / 硅基流动 / Groq 等 OpenAI 兼容接口）。
- **划词原地翻译与中英切换**：在思考卡片的英文或中文区域选中任意单词/短语，选区右上角自动弹出悬浮工具条 **`译 翻译 | 🔊 朗读`**，点击即可原地在中英文之间自由切换。
- **划词高清朗读**：支持自动识别中/英文单词或短语并在线合成 MP3 发音（免 Key，带内存缓存，离线自动降级至浏览器语音合成）。
- **按需开关与范围控制**：
  - 默认开启 **`仅最新轮`** 模式：打开长对话时只自动翻译最新一轮思考，避免一次性批量翻译几十条历史记录；历史轮次支持单条点「翻译」、整轮点「翻译本轮」，或一键切换 **`全部轮次`**。
  - 顶部 **`翻译: 开 / 关`**：关闭后停止后台自动翻译，未翻译卡片直接展示英文原版。
  - 快捷栏 **`划词译读: 开 / 关`**：关闭后选中文本不再弹出悬浮条，方便纯粹复制。
- **自动代理支持**：自动读取环境变量（`HTTP_PROXY`/`HTTPS_PROXY`）及 Windows 系统代理，也支持在设置中手动指定或 `direct` 强制直连。
- **自动跟随与原生主题适配**：默认自动跟随最新活跃对话，支持「仅中文 / 中英对照」切换，自动适配 Antigravity 亮色与暗色主题。

## 环境要求

- [Node.js](https://nodejs.org/) >= 18（推荐 Node.js 20+）
- Google Antigravity（支持 MCP Apps 的桌面端）

## 安装方法

1. 将仓库克隆到 Antigravity 的全局插件目录：

   **Windows (PowerShell)：**
   ```powershell
   git clone https://github.com/Yang-Hongfei/antigravity-thinking-zh.git "$env:USERPROFILE\.gemini\config\plugins\thinking-zh"
   cd "$env:USERPROFILE\.gemini\config\plugins\thinking-zh"
   npm install
   npm run build:ui
   ```

   **macOS / Linux：**
   ```bash
   git clone https://github.com/Yang-Hongfei/antigravity-thinking-zh.git ~/.gemini/config/plugins/thinking-zh
   cd ~/.gemini/config/plugins/thinking-zh
   npm install
   npm run build:ui
   ```

2. Antigravity 会自动发现并启用 `thinking-zh` 插件（如正在运行，可在 **Customizations / MCP Servers** 中刷新或在侧边栏直接打开）。

## 使用方法

1. 点击右侧辅助面板顶部的 **“+”** 菜单 → 选择 **中文思考**（或从左侧导航栏点击 **中文思考**）。
2. 也可以直接在对话中发送：“打开中文思考面板”。
3. 点击面板右上角 **⚙** 可自由切换翻译引擎、测试连接或清空本地缓存。

## 隐私与安全说明

- 所有自定义 API Key 与翻译缓存仅保存在本机插件数据目录（`${PLUGIN_DATA}`），**不会写入源码目录，也不会发送给对话模型**。

## 开发与构建

```bash
# 重新打包侧边栏单文件 UI（dist/app.html）
npm run build:ui
```

## License

[MIT](./LICENSE)
