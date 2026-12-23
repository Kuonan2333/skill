# seedance-video-replica

一个面向 **Seedance 2.6** 的高保真视频分析与复刻 Agent Skill。

当你要求 Agent 分析或复刻本地视频时，本 Skill 会驱动 Agent 通过**多轮分层精细观片（含画面与原声音频）**，完整还原原视频的剧情情节、台词与语气、运镜方式、人物情绪、动作物理细节、场景空间陈设、光影环境以及背景其他人物，最终输出一段纯净、可直接复制用于 **Seedance 2.6** 生成的标准化中文提示词。

---

## 核心特性

- **三遍分层精细观片**：先用零依赖探测脚本精准获取视频时长、画幅和音轨并自动规划分片窗口，随后按“全片音画摸底 → 高分辨率快切与细节补帧 → 音画对齐一致性核验”三遍精看，避免长视频截断与快切漏镜。
- **严格四段式 Seedance 2.6 输出规范**：
  - `【基础参数】：` 极简锁定四项——视频风格、无任何字幕、无任何水印、无任何背景音乐。
  - `【角色】：` 全面覆盖主角、配角与背景其他人物，强锚定外貌、服饰与称呼，且**不写手里拿着什么道具**（避免跨镜头道具粘手穿帮）。
  - `【场景】：` 按空间方位建立建筑、陈设、关键道具数量配色与光影地图，支持单场景与多场景切换。
  - `【Actions】：` 严格按原片真实切镜从 `镜头1` 连续编号到底（无论 1 镜还是上百镜，绝不合并或省略），自动剥离后期字幕、水印、BGM 及“哔”声消音干扰。
- **跨平台零依赖辅助脚本**：内置纯 Node.js 编写的 `scripts/probe_video.js`，无需预先安装 `ffmpeg` 即可流式解析 MP4 / WebM 的时长、分辨率、竖拍旋转朝向与音轨信息。
- **跨 Agent 通用**：遵循标准 `SKILL.md` 目录规范，可直接安装在 Antigravity、Claude Code、Codex、Cursor 等主流 Agent 中使用。

---

## 目录结构

```text
seedance-video-replica/
├── SKILL.md                             # 主 Skill 指令文档（入口与完整工作流）
├── references/
│   ├── observation-checklist.md         # 分片参数策略与六大核心维度观片排查表
│   ├── prompt-spec-and-lexicon.md       # Seedance 2.6 写作规范、镜头词典与防穿帮技巧
│   └── format-examples.md               # 标准四段式结构与颗粒度参考范例
├── scripts/
│   └── probe_video.js                   # 零依赖本地视频元数据与分片窗口探测脚本（Node.js）
├── README.md
├── LICENSE
└── .gitignore
```

---

## 多设备 / 多 Agent 安装方式

将下方命令中的 `<你的GitHub用户名>` 替换为你的实际 GitHub 用户名即可。

### 方式一：使用通用 Skills CLI 一键安装（推荐，自动适配多 Agent）

```bash
npx skills add <你的GitHub用户名>/seedance-video-replica
```

### 方式二：Antigravity 安装

**全局安装（所有工作区通用）**：

- **Windows (PowerShell)**：
  ```powershell
  git clone https://github.com/<你的GitHub用户名>/seedance-video-replica.git "$env:USERPROFILE\.gemini\config\skills\seedance-video-replica"
  ```
- **macOS / Linux**：
  ```bash
  git clone https://github.com/<你的GitHub用户名>/seedance-video-replica.git ~/.gemini/config/skills/seedance-video-replica
  ```

**项目级安装（仅当前项目生效）**：

```bash
git clone https://github.com/<你的GitHub用户名>/seedance-video-replica.git .agents/skills/seedance-video-replica
```

### 方式三：Claude Code / Codex / Cursor 安装

- **Claude Code（全局）**：
  ```bash
  git clone https://github.com/<你的GitHub用户名>/seedance-video-replica.git ~/.claude/skills/seedance-video-replica
  ```
- **Codex（全局）**：
  ```bash
  git clone https://github.com/<你的GitHub用户名>/seedance-video-replica.git ~/.codex/skills/seedance-video-replica
  ```
- **Cursor（项目级）**：
  ```bash
  git clone https://github.com/<你的GitHub用户名>/seedance-video-replica.git .cursor/skills/seedance-video-replica
  ```

### 后续更新同步

进入已克隆的 Skill 目录执行：

```bash
git pull
```

---

## 运行前提

- **Node.js**（用于运行 `scripts/probe_video.js` 自动探测视频时长和分辨率；无 Node 时 Agent 仍可直接分段观片）。
- **视频格式**：原生推荐 `.mp4` / `.webm`；若需分析 `.mov` / `.mkv` / `.avi` 等封装格式，或在不支持原生视频窗口读取的 Agent 中使用时，建议本机安装 `ffmpeg`。

---

## 使用示例

安装完成后，在对话中直接给出视频路径或诉求即可触发：

- `帮我复刻这个视频：E:\视频复刻\sample.mp4`
- `分析一下这个视频，给我 Seedance 2.6 中文提示词`
- `只复刻这个视频 0:15 到 0:45 的片段`
- `复刻这个视频的运镜、动作和情绪，但把主角换成古风白衣女子`

---

## 首次上传到 GitHub 参考步骤

1. 在 GitHub 上新建一个空仓库，命名建议为 `seedance-video-replica`（不要勾选 Initialize README / .gitignore）。
2. 上传方式二选一：
   - **网页端直接上传**：在新建的空仓库页面点击 **uploading an existing file**，将本文件夹内所有文件与子目录拖入提交即可。
   - **命令行推送（已安装 Git 时）**：
     ```bash
     cd seedance-video-replica
     git init
     git add .
     git commit -m "feat: add seedance-video-replica skill"
     git branch -M main
     git remote add origin https://github.com/<你的GitHub用户名>/seedance-video-replica.git
     git push -u origin main
     ```
