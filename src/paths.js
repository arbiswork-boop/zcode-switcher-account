'use strict';
/**
 * 路径常量（跨平台：Windows + Linux）
 *
 * ZCode 客户端的登录态文件（所有平台相同布局）：
 *   ~/.zcode/v2/credentials.json   -> 加密的 OAuth token（enc:v1:...）
 *   ~/.zcode/v2/config.json        -> 每个 provider 的 apiKey JWT（明文，含 user_id）
 *
 * ZCode 客户端可执行文件：
 *   Windows: C:\Program Files\ZCode\ZCode.exe（及若干候选）
 *   Linux:   AppImage（~/.local/opt/zcode/ZCode-*-linux-x64.AppImage），
 *            经由 ZCODE_BIN 环境变量 / .desktop Exec / PATH 上的 zcode 检测
 */
const os = require('os');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

const IS_WIN = process.platform === 'win32';

const HOME = os.homedir();
const APPDATA = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');

// ZCode 数据目录（Linux 与 Windows 一致：~/.zcode/v2）
const ZCODE_V2_DIR = path.join(HOME, '.zcode', 'v2');

// 登录态文件（这两份构成一份完整账号快照）
const CREDENTIALS_FILE = path.join(ZCODE_V2_DIR, 'credentials.json');
const CONFIG_FILE = path.join(ZCODE_V2_DIR, 'config.json');

// ---- Windows: ZCode 客户端安装目录候选（按优先级排列，首个存在的将被采用）----
// 当前机器实测：C:\Program Files\ZCode\ZCode.exe
const PROGRAM_FILES = process.env.ProgramFiles || 'C:\\Program Files';
const PROGRAM_FILES_X86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
const LOCAL_APPDATA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const ZCODE_EXE_CANDIDATES_WIN = [
  path.join(PROGRAM_FILES, 'ZCode', 'ZCode.exe'),
  path.join(PROGRAM_FILES_X86, 'ZCode', 'ZCode.exe'),
  path.join(LOCAL_APPDATA, 'Programs', 'ZCode', 'ZCode.exe'),
  path.join(APPDATA, '..', 'Local', 'Programs', 'ZCode', 'ZCode.exe'),
  'D:\\Program Files\\ZCode\\ZCode.exe',
];
// 对外保留旧名字（兼容外部引用）
const ZCODE_EXE_CANDIDATES = ZCODE_EXE_CANDIDATES_WIN;

// ---- Linux: ZCode 客户端可执行文件候选目录 ----
// AppImage 通常装在 ~/.local/opt/zcode/ 下；同时扫描 ~/Applications、~/.local/bin 等
const LINUX_APPIMAGE_DIRS = [
  path.join(HOME, '.local', 'opt', 'zcode'),
  path.join(HOME, 'Applications'),
  path.join(HOME, '.local', 'bin'),
];

// 账号快照存储目录（放在本工具目录下，避免污染 v2）
const STORE_DIR = path.join(__dirname, '..', 'accounts');

/**
 * 去掉 .desktop Exec 行里的占位符字段：%U %u %F %f %i %c %k %d %D %n %N %v %m 等。
 * 同时处理被引号包裹的占位符，如 "%U"。仅保留真正的可执行命令与参数。
 * @param {string} execLine
 * @returns {string}
 */
function stripDesktopPlaceholders(execLine) {
  if (!execLine) return '';
  // 先按字段切分，逐字段判断：纯占位符字段丢弃，其余保留
  // 简单 tokenizer：尊重双引号
  const tokens = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < execLine.length; i++) {
    const ch = execLine[i];
    if (ch === '"') { inQ = !inQ; continue; }
    if (/\s/.test(ch) && !inQ) {
      if (cur) tokens.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  const filtered = tokens.filter((t) => !/^%[a-zA-Z]+$/.test(t));
  return filtered.join(' ');
}

/**
 * 解析 .desktop 文件的 Exec 行，返回 { cmd, args, raw }。
 * @param {string} desktopPath
 * @returns {{cmd:string, args:string[], raw:string}|null}
 */
function parseDesktopExec(desktopPath) {
  try {
    const text = fs.readFileSync(desktopPath, 'utf8');
    const lines = text.split(/\r?\n/);
    let execRaw = '';
    let inDesktop = true;
    for (const line of lines) {
      const m = line.match(/^\s*Exec\s*=\s*(.*)$/);
      if (m) { execRaw = m[1].trim(); break; }
      // 进入其它 section 后停止（Exec 只在 [Desktop Entry] 有效）
      if (/^\[/.test(line) && line.trim() !== '[Desktop Entry]') inDesktop = false;
    }
    if (!execRaw) return null;
    const cleaned = stripDesktopPlaceholders(execRaw);
    if (!cleaned) return null;
    // 再次按引号/空格切分，得到 cmd + args
    const parts = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (ch === '"') { inQ = !inQ; continue; }
      if (/\s/.test(ch) && !inQ) { if (cur) parts.push(cur); cur = ''; }
      else cur += ch;
    }
    if (cur) parts.push(cur);
    if (!parts.length) return null;
    return { cmd: parts[0], args: parts.slice(1), raw: execRaw };
  } catch (_) {
    return null;
  }
}

/**
 * 在指定目录查找最新的 ZCode AppImage（按文件名版本号排序，取最大）。
 * @param {string} dir
 * @returns {string|null}
 */
function findAppImageInDir(dir) {
  try {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return null;
    const files = fs.readdirSync(dir).filter((f) => /ZCode.*linux.*x64\.AppImage$/i.test(f));
    if (!files.length) return null;
    files.sort(); // 字典序：3.1.1 > 3.1.0
    return path.join(dir, files[files.length - 1]);
  } catch (_) {
    return null;
  }
}

/**
 * Linux: 在常见位置搜索 ZCode 可执行文件/AppImage。
 * 优先级：
 *   1) process.env.ZCODE_BIN（用户显式指定）
 *   2) ~/.local/share/applications/*.desktop 的 Exec=
 *   3) ~/.local/opt/zcode 等目录下的最新 AppImage
 *   4) PATH 上的 zcode / ZCode（注意：可能是 AppImage 临时挂载点，作为最后兜底）
 * @returns {{cmd:string, args:string[], via:string}|null}
 */
function findZCodeLinux() {
  // 1) 环境变量
  if (process.env.ZCODE_BIN && fs.existsSync(process.env.ZCODE_BIN)) {
    return { cmd: process.env.ZCODE_BIN, args: [], via: 'ZCODE_BIN' };
  }

  // 2) .desktop 文件（多个位置，按优先级）
  const desktopDirs = [
    path.join(HOME, '.local', 'share', 'applications'),
    '/usr/share/applications',
    '/usr/local/share/applications',
  ];
  for (const d of desktopDirs) {
    try {
      if (!fs.existsSync(d)) continue;
      const entries = fs.readdirSync(d).filter((f) => /\.desktop$/i.test(f) && /zcode/i.test(f));
      for (const f of entries) {
        const parsed = parseDesktopExec(path.join(d, f));
        if (parsed && parsed.cmd && fs.existsSync(parsed.cmd)) {
          return { cmd: parsed.cmd, args: parsed.args, via: `desktop:${f}` };
        }
      }
    } catch (_) {}
  }

  // 3) AppImage 目录
  for (const d of LINUX_APPIMAGE_DIRS) {
    const ai = findAppImageInDir(d);
    if (ai) return { cmd: ai, args: [], via: `appimage:${d}` };
  }

  // 4) PATH 兜底（which/where）
  try {
    const cmd = IS_WIN ? 'where ZCode 2>nul & where zcode 2>nul' : 'command -v ZCode; command -v zcode';
    const out = execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const line = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    // 跳过 AppImage 临时挂载点（/tmp/.mount_*），它们不稳定
    if (line && !/\/tmp\/\.mount_/.test(line) && fs.existsSync(line)) {
      return { cmd: line, args: [], via: 'PATH' };
    }
  } catch (_) {}

  return null;
}

/**
 * 找到 ZCode 客户端的实际路径（跨平台）。
 * Windows 返回 exe 路径字符串；Linux 返回 AppImage/可执行文件路径字符串。
 * 需要完整命令（含参数）时用 findZCodeLaunch()。
 */
function findZCodeExe() {
  if (IS_WIN) {
    for (const p of ZCODE_EXE_CANDIDATES_WIN) {
      try {
        if (fs.existsSync(p)) return p;
      } catch (_) {}
    }
    return null;
  }
  const found = findZCodeLinux();
  return found ? found.cmd : null;
}

/**
 * 返回启动 ZCode 所需的完整命令信息（含参数）。
 * Windows: { cmd: '<exe>', args: [], via: 'win' }
 * Linux:   { cmd, args, via } 或 null
 * 用于 launch / 状态展示。不存在则返回 null。
 */
function findZCodeLaunch() {
  if (IS_WIN) {
    const exe = findZCodeExe();
    return exe ? { cmd: exe, args: [], via: 'win' } : null;
  }
  return findZCodeLinux();
}

module.exports = {
  HOME,
  APPDATA,
  ZCODE_V2_DIR,
  CREDENTIALS_FILE,
  CONFIG_FILE,
  ZCODE_EXE_CANDIDATES,
  LINUX_APPIMAGE_DIRS,
  STORE_DIR,
  findZCodeExe,
  findZCodeLaunch,
  // 导出供测试/调试
  stripDesktopPlaceholders,
  parseDesktopExec,
};
