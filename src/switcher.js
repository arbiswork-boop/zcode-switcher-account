'use strict';
/**
 * 切换核心：进程检测 / 备份当前 / 替换登录态 / 回滚（跨平台：Windows + Linux）
 *
 * 安全策略：
 *   1. 切换前必须关闭 ZCode（运行中改 credentials.json/config.json 不可靠，且客户端会回写）
 *   2. 替换前先把当前两份文件备份到 .last（用于一键回滚）
 *   3. 原子写：先写 .tmp 再 rename，避免半写状态损坏登录态
 */
const fs = require('fs');
const path = require('path');
const { exec, execSync } = require('child_process');
const { CREDENTIALS_FILE, CONFIG_FILE, findZCodeExe, findZCodeLaunch } = require('./paths');

const IS_WIN = process.platform === 'win32';

const BACKUP_DIR = path.join(__dirname, '..', '.last'); // 上次切换前的登录态（回滚用）

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Windows: ZCode 主进程的 IMAGENAME（tasklist 用）
 */
const WIN_IMAGENAME = 'ZCode.exe';

/** 把字符串转义为 pgrep -f 的固定字符串正则（消除正则元字符干扰） */
function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ============================================================================
// 进程检测（跨平台）
// ============================================================================

/**
 * 检测 ZCode 是否在运行
 *
 * Windows: tasklist /FI IMAGENAME eq ZCode.exe
 * Linux:   精确 comm == ZCode，或命令行含 AppImage 路径；
 *          不用宽泛的 grep 'zcode'（会误匹配 zcode-cli、zcode-host、本工具）
 */
function isZCodeRunning() {
  if (IS_WIN) {
    try {
      const out = execSync('tasklist /FI "IMAGENAME eq ' + WIN_IMAGENAME + '" /NH /FO CSV', {
        encoding: 'utf8',
        windowsHide: true,
      });
      return new RegExp('"' + WIN_IMAGENAME + '"', 'i').test(out);
    } catch (_) {
      return false;
    }
  }

  // Linux
  try {
    // 1) 精确 comm == ZCode
    try {
      execSync('pgrep -x ZCode', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      return true;
    } catch (_) {}

    // 2) AppImage 文件路径出现在命令行里
    const launch = findZCodeLaunch();
    if (launch && launch.cmd) {
      const pat = escapeRegex(launch.cmd);
      try {
        execSync('pgrep -f ' + JSON.stringify(pat), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        return true;
      } catch (_) {}
    }
    return false;
  } catch (_) {
    return false;
  }
}

/**
 * Linux：收集 ZCode 主进程 PID（comm==ZCode + 命令行含 AppImage 路径），去重。
 * 不收集 zcode-cli / zcode-host / crashpad 等子进程（它们会随主进程退出）。
 * @returns {number[]}
 */
function collectZCodePids() {
  const pidSet = new Set();

  // 1) 精确 comm == ZCode
  try {
    const out = execSync('pgrep -x ZCode', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    for (const line of out.split(/\r?\n/)) {
      const n = parseInt(line.trim(), 10);
      if (n > 0) pidSet.add(n);
    }
  } catch (_) {}

  // 2) AppImage 文件路径在命令行里的进程（真正的 Electron 主进程入口）
  const launch = findZCodeLaunch();
  if (launch && launch.cmd) {
    try {
      const pat = escapeRegex(launch.cmd);
      const out = execSync('pgrep -f ' + JSON.stringify(pat), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const line of out.split(/\r?\n/)) {
        const n = parseInt(line.trim(), 10);
        if (n > 0 && n !== process.pid) pidSet.add(n);
      }
    } catch (_) {}
  }

  return Array.from(pidSet);
}

/**
 * 关闭 ZCode（所有进程）。等待最多 waitMs。
 *
 * Windows: taskkill /F /IM ZCode.exe
 * Linux:   先 SIGTERM，等待优雅退出；超时未退再 SIGKILL。
 *          只针对 ZCode 主进程（comm==ZCode / AppImage 路径），不杀宽泛的 'zcode' grep。
 */
async function killZCode({ waitMs = 8000 } = {}) {
  if (!isZCodeRunning()) return true;

  if (IS_WIN) {
    try {
      execSync('taskkill /F /IM ' + WIN_IMAGENAME, { encoding: 'utf8', windowsHide: true, stdio: 'ignore' });
    } catch (_) {
      // 即使 taskkill 失败也继续等
    }
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (!isZCodeRunning()) return true;
      await sleep(400);
    }
    return !isZCodeRunning();
  }

  // Linux：收集目标 PID，逐一发信号
  const pids = collectZCodePids();
  if (!pids.length) return !isZCodeRunning();

  // SIGTERM 优雅退出
  for (const pid of pids) {
    try { process.kill(pid, 'SIGTERM'); } catch (_) {}
  }
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (!isZCodeRunning()) return true;
    await sleep(400);
  }
  // 仍未退出 → SIGKILL
  for (const pid of collectZCodePids()) {
    try { process.kill(pid, 'SIGKILL'); } catch (_) {}
  }
  await sleep(500);
  return !isZCodeRunning();
}

/**
 * 启动 ZCode
 *
 * Windows: 直接 exec exe，detached
 * Linux:   用检测到的 AppImage/可执行文件 + 参数，spawn detached，不阻塞；
 *          DISPLAY/WAYLAND 由调用环境继承。
 */
function launchZCode() {
  if (IS_WIN) {
    const exe = findZCodeExe();
    if (!exe) throw new Error('找不到 ZCode.exe，请确认安装路径（paths.js 里 ZCODE_EXE_CANDIDATES_WIN），或设置 ZCODE_BIN');
    try {
      exec('"' + exe + '"', { windowsHide: false, detached: true, stdio: 'ignore' }).unref();
      return true;
    } catch (e) {
      throw new Error('启动 ZCode 失败: ' + e.message);
    }
  }

  // Linux
  const launch = findZCodeLaunch();
  if (!launch || !launch.cmd) {
    throw new Error(
      '找不到 ZCode 可执行文件。请：\n' +
      '  1) 设置环境变量 ZCODE_BIN 指向 AppImage，或\n' +
      '  2) 确保 ~/.local/opt/zcode/*.AppImage 或 ~/.local/share/applications/zcode.desktop 存在。\n' +
      '可改用 `use <id> --no-restart` 切换后手动启动 ZCode。'
    );
  }
  const { spawn } = require('child_process');
  try {
    const child = spawn(launch.cmd, launch.args || [], {
      detached: true,
      stdio: 'ignore',
      env: process.env,
    });
    child.unref();
    return true;
  } catch (e) {
    throw new Error('启动 ZCode 失败: ' + e.message);
  }
}

/** 读取一份登录态（两个文件内容） */
function readSnapshot() {
  return {
    credentials: fs.readFileSync(CREDENTIALS_FILE, 'utf8'),
    config: fs.readFileSync(CONFIG_FILE, 'utf8'),
  };
}

/** 原子写入一份登录态：先 .tmp 再 rename */
function writeSnapshot(snap) {
  atomicWrite(CREDENTIALS_FILE, snap.credentials);
  atomicWrite(CONFIG_FILE, snap.config);
}

function atomicWrite(filePath, content) {
  const tmp = filePath + '.zcas.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  // rename 原子（同盘）
  fs.renameSync(tmp, filePath);
}

/**
 * 切换到指定账号快照
 * @param {{credentials:string, config:string}} target
 * @param {{restart?:boolean, force?:boolean}} opts
 *   - restart: 切换后自动重启 ZCode（默认 true）
 *   - force:   即使 ZCode 在运行也强制 kill（默认 true，否则切换不可靠）
 */
async function switchTo(target, opts = {}) {
  const { restart = true, force = true } = opts;

  if (!target || !target.credentials || !target.config) {
    throw new Error('目标账号快照不完整');
  }

  const running = isZCodeRunning();
  if (running && !force) {
    throw new Error('ZCode 正在运行，请先关闭，或使用 --force 强制切换');
  }

  // 1. 关闭 ZCode
  if (running) {
    const ok = await killZCode();
    if (!ok) throw new Error('关闭 ZCode 超时，已取消切换（避免登录态损坏）');
  }

  // 2. 备份当前登录态到 .last（用于回滚）
  try {
    if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.writeFileSync(path.join(BACKUP_DIR, 'credentials.json'), fs.readFileSync(CREDENTIALS_FILE, 'utf8'), 'utf8');
    fs.writeFileSync(path.join(BACKUP_DIR, 'config.json'), fs.readFileSync(CONFIG_FILE, 'utf8'), 'utf8');
  } catch (e) {
    throw new Error('备份当前登录态失败: ' + e.message);
  }

  // 3. 原子替换
  try {
    writeSnapshot(target);
  } catch (e) {
    // 替换失败：尝试用刚备份的 .last 恢复
    try { restoreLast(); } catch (_) {}
    throw new Error('写入登录态失败，已自动回滚: ' + e.message);
  }

  // 4. 重启
  let launched = false;
  if (restart) {
    try { launchZCode(); launched = true; } catch (e) {
      console.warn('⚠ 启动 ZCode 失败（登录态已切换）: ' + e.message);
    }
  }

  return { restarted: launched, wasRunning: running };
}

/** 回滚到 .last（切换前的登录态） */
async function rollback(opts = {}) {
  const { restart = true, force = true } = opts;
  if (!fs.existsSync(path.join(BACKUP_DIR, 'credentials.json'))) {
    throw new Error('没有可回滚的备份（.last 不存在）');
  }
  if (isZCodeRunning() && !force) {
    throw new Error('ZCode 正在运行，请先关闭，或使用 --force');
  }
  if (isZCodeRunning()) {
    const ok = await killZCode();
    if (!ok) throw new Error('关闭 ZCode 超时');
  }
  restoreLast();
  let launched = false;
  if (restart) { try { launchZCode(); launched = true; } catch (_) {} }
  return { restarted: launched };
}

function restoreLast() {
  const c = fs.readFileSync(path.join(BACKUP_DIR, 'credentials.json'), 'utf8');
  const g = fs.readFileSync(path.join(BACKUP_DIR, 'config.json'), 'utf8');
  atomicWrite(CREDENTIALS_FILE, c);
  atomicWrite(CONFIG_FILE, g);
}

/** 是否存在可回滚的 .last 备份 */
function hasLastBackup() {
  return fs.existsSync(path.join(BACKUP_DIR, 'credentials.json')) &&
         fs.existsSync(path.join(BACKUP_DIR, 'config.json'));
}

module.exports = {
  isZCodeRunning,
  killZCode,
  launchZCode,
  readSnapshot,
  writeSnapshot,
  switchTo,
  rollback,
  hasLastBackup,
  collectZCodePids,
  BACKUP_DIR,
};
