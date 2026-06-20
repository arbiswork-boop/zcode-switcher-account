# ZCode 账号无感切换工具（zcode-account-switcher）

> **Русская версия / Russian**: см. раздел [Использование (RU)](#использование-ru) ниже — краткий обзор команд и предупрежждения по безопасности.
> Для полного описания смотрите китайскую часть ниже.

一个**可视化**的 ZCode 账号切换工具，提供**桌面版（Electron 图形界面）**和 **CLI 命令行版**两种形态，**一键切换 ZCode 客户端的登录账号**，免去每次重新走 OAuth + 验证码登录的繁琐流程。

## 适用场景

- 经常在多个 ZCode 账号之间切换。
- 不想重复进行 OAuth 登录和验证码验证。
- 希望用桌面图形界面管理多个本地账号快照。
- 希望保留 CLI 能力用于脚本化或快速排查。

---

## 桌面版（推荐 · 图形界面）

1、下载整个包后，双击 `启动桌面版.bat` 即可，首次会自动安装依赖并构建界面，之后直接启动。

<img width="396" height="402" alt="1c99b54906ffc7fe2746bdb262d0817e" src="https://github.com/user-attachments/assets/7a4fbe69-dbe7-48ce-805b-97ef8c0262e6" />

2、点击右上角添加账号，会弹出浏览器窗口

<img width="2592" height="1706" alt="image" src="https://github.com/user-attachments/assets/959e26a3-a8a2-4a5d-8525-0b93ef9d2346" />

3、在弹出的浏览器中输入完毕账号信息，登录以后，就无须操作了，软件自行获取账号信息

<img width="2997" height="1242" alt="bf0b9f0e45315aafa8d6d48d29b04536" src="https://github.com/user-attachments/assets/7fffdf6a-ec40-47d8-98c9-1eb76ddb6dad" />

4、等待系统获取完账号信息以后，列表会出现这样一条数据

<img width="1899" height="1250" alt="bc06e94e286224aa6c9c624fcfff2984" src="https://github.com/user-attachments/assets/48953c59-3f50-4e3d-8332-4ee4074c1ad9" />


---

## 原理

ZCode 客户端的登录态全部由这两个文件承载（Windows）：

| 文件 | 内容 |
|------|------|
| `%USERPROFILE%\.zcode\v2\credentials.json` | `enc:v1:...` 加密的 OAuth token（`oauth:zai:access_token` / `zcodejwttoken` / `oauth:zai:user_info`） |
| `%USERPROFILE%\.zcode\v2\config.json` | 每个 provider 段里的 `apiKey`（明文 JWT，base64 payload 含 `user_id`） |

这两份文件合起来 = **一份完整登录态**。工具做的事：

1. **capture**：把当前这两份文件整体存成一个「账号快照」
2. **use**：关闭 ZCode → 备份当前登录态到 `.last` → 用快照**原子替换**这两份文件 → 重启 ZCode
3. 账号身份（指纹）从 `config.json` 里启用 provider 的 `apiKey` JWT 解出 `user_id`，去重 + 命名

切换本质是「换登录态文件 + 重启」，所以叫**无感切换**——不用再扫码、不再碰验证码。

---

## CLI 版（命令行 · 备用）

只需 Node.js ≥ 18，**零依赖**（不用 `npm install`）。

```cmd
cd zcode-account-switcher
node src/cli.js status
node src/cli.js quota
```

根目录也提供了 npm 转发脚本：

```cmd
npm run status
npm run quota
npm run build
npm run desktop
```

可选：建一个快捷别名（在 PowerShell `$PROFILE` 里加）：
```powershell
function zcas { node "<项目路径>\zcode-account-switcher\src\cli.js" @args }
```
之后即可 `zcas status` / `zcas use 1`。

---

## 使用流程

### 第一次：为每个账号各做一次 capture

ZCode 每登录一个账号后，在**该账号已登录**的状态下执行一次：

```cmd
node src/cli.js capture --name "主账号"
```

然后退出 ZCode → 用另一个账号登录 → 再 capture：

```cmd
node src/cli.js capture --name "小号A"
```

重复直到所有账号都存好。

### 日常切换

```cmd
:: 看当前账号 + 列表
node src/cli.js status

:: 切到序号 2 的账号（自动关闭并重启 ZCode）
node src/cli.js use 2

:: 或用 id（支持前缀，如 a869）
node src/cli.js use a869
```

### 万一切换出问题

```cmd
:: 回滚到切换前的登录态（用 .last 备份）
node src/cli.js rollback
```

---

## 命令一览

| 命令 | 作用 |
|------|------|
| `status` | 查看当前登录账号 + 已保存账号列表（默认命令） |
| `list` | 列出所有已保存账号 |
| `quota` | 查询当前账号额度（总量、已用、剩余、分项） |
| `capture [--name 名称] [--note 备注] [--overwrite]` | 把当前登录态存为快照（同名已存在时加 `--overwrite` 覆盖） |
| `use <id\|序号> [--no-restart] [--force]` | 切换账号（默认自动重启 ZCode；`--no-restart` 只换文件不启动） |
| `delete <id\|序号>` | 删除某个账号快照 |
| `rename <id\|序号> <新名称>` | 重命名 |
| `rollback [--no-restart]` | 回滚到切换前（`.last`） |
| `kill` / `launch` | 手动关闭 / 启动 ZCode |

`<id|序号>` 既支持列表里的序号（`1`/`2`/`3`），也支持账号短 id，还支持 id 前缀（如 `a869` 匹配 `a869314f`）。

---

## 安全机制

- **切换前必须关闭 ZCode**：运行中改登录态文件不可靠（客户端会回写覆盖）。工具默认 `--force` 自动 kill；不加则拒绝切换并提示。
- **自动备份**：每次 `use` 前先把当前两份文件备份到 `.last/`，随时可 `rollback`。
- **原子写入**：先写 `.tmp` 再 rename，避免半写状态损坏登录态。
- **写入失败自愈**：替换阶段若出错，自动用 `.last` 恢复，不会留下损坏状态。
- **指纹去重**：同一账号重复 `capture` 会提示已存在（加 `--overwrite` 才覆盖）。

---

## 目录结构

```
zcode-account-switcher/
├── src/                          # 后端核心（CLI + 桌面版共用，纯 CommonJS，零依赖）
│   ├── paths.js                  # 路径常量（v2 目录、ZCode.exe 定位）
│   ├── fingerprint.js            # JWT 解码取 user_id 作为账号指纹
│   ├── manager.js                # 快照增删查改（list/capture/use/delete/rename）
│   ├── switcher.js               # 进程检测 / 备份 / 原子替换 / 回滚
│   └── cli.js                    # CLI 命令路由（UTF-8 输出修复）
├── desktop/                      # Electron 桌面应用
│   ├── main.js                   # 主进程：建窗口 + IPC + 日志
│   ├── preload.js                # contextBridge 安全桥接
│   ├── index.html                # Vite 入口（开发用）
│   ├── vite.config.js            # React 构建配置
│   ├── assets/icon.png           # 应用图标
│   └── renderer/                 # React 前端（App + 4 组件 + 暗色主题）
├── accounts/                     # 账号快照（<id>.meta.json + <id>.snap.json，自动生成，勿提交）
├── .last/                        # 上次切换前的登录态（回滚用，自动生成，勿提交）
├── 启动桌面版.bat                 # 双击启动桌面应用（生产模式）
├── 启动桌面版-开发模式.bat         # 开发模式（vite 热更新）
├── package.json
└── README.md
```

---

## 发布前安全提醒

公开发布或上传 GitHub 前，请再次确认仓库中不包含以下内容：

- `accounts/`、`.last/`、`browser_profile/` 等本地账号和登录态目录。
- `.har`、`.log`、token、cookie、session 等敏感文件。
- `node_modules/`、构建产物、临时分析脚本等本地开发文件。

---

## 常见问题

**Q: 切换后 ZCode 里还显示旧账号？**
A: 确认切换时 ZCode 已被关闭并重启（`status` 显示「运行中」的话，`use` 会自动 kill+launch）。若用 `--no-restart`，需手动重启 ZCode 才生效。

**Q: `status` 显示「无法识别当前登录账号」？**
A: 说明当前 `config.json` 里没有带明文 JWT apiKey 的 provider（可能全是 `enc:` 加密或未登录）。此时仍可切换（用快照里的整份文件），只是指纹会落到弱哈希兜底，建议每个账号在「明文 apiKey provider 启用」时做 capture。

**Q: 账号快照里的 token 会过期吗？**
A: 会。`access_token` 有有效期。但 ZCode 客户端启动后会用 refresh 机制自动续期，所以快照主要保存的是「登录身份」，续期由客户端负责。若某账号长时间不用导致 refresh 也失效，重新登录一次再 `capture --overwrite` 即可。

**Q: 换电脑了怎么办？**
A: 把 `accounts/` 整个目录拷过去即可（前提是新机器也装了 ZCode 且 `.zcode/v2` 路径一致）。

---

⚠️ 免责声明
本项目仅供学习研究和个人使用，严禁用于商业用途或对外提供服务。

使用本项目产生的一切后果（包括但不限于账号封禁、法律风险）由使用者自行承担

本项目不存储、不收集任何用户数据

如有侵权，请联系删除

请遵守 Z.AI / 智谱 的服务条款，合理使用，避免对官方服务造成压力

此项目是纯粹研究交流学习性质！

## Использование (RU)

Инструмент переключения аккаунтов ZCode: сохраняет снимки логина и позволяет **переключаться между аккаунтами в один клик**, без повторного входа через OAuth и код подтверждения. Доступен как **десктоп-приложение (Electron)**, так и **CLI**.

### Установка / запуск

- Требуется Node.js ≥ 18. CLI — **без зависимостей** (без `npm install`).
- Десктоп (Linux): см. `desktop/` (`npm install` внутри `desktop/`, затем `npm run build` и `npm start`). На Windows — двойной клик по `启动桌面版.bat`.

#### Если `npm run desktop` падает с «Electron failed to install correctly»

Симптом: при запуске `npm run desktop` ошибка `Electron failed to install correctly, please delete node_modules/electron and try installing again`. Причина — **postinstall-скрипт Electron не отработал**, и бинарник `desktop/node_modules/electron/dist/electron` не скачан/не распакован. Чаще всего это npm 11+ с новой моделью `allow-scripts`, которая по умолчанию блокирует postinstall.

Восстановление (один раз):

```sh
cd desktop
# 1) убедиться, что postinstall разрешён (desktop/.npmrc уже содержит ignore-scripts=false)
# 2) на npm 11+ одобрить скрипт electron явно:
npm approve-scripts electron          # если спросит — подтверждаем
# 3) запустить установщик electron вручную (скачает + распакует бинарник):
node node_modules/electron/install.js
# проверка:
cat node_modules/electron/path.txt    # должно быть: electron
node_modules/electron/dist/electron --version   # напр. v33.4.11
```

Если `node_modules/electron/dist/` осталась пустой после `install.js` (extract-zip иногда обрывается), распакуйте архив из кэша вручную:

```sh
rm -rf node_modules/electron/dist
unzip -o ~/.cache/electron/*/electron-v*-linux-x64.zip -d node_modules/electron/dist
echo -n "electron" > node_modules/electron/path.txt   # path.txt ДОЛЖЕН содержать только слово electron
node_modules/electron/dist/electron --version
```

Важно: `desktop/node_modules/electron/path.txt` должен содержать **только `electron`** (имя бинарника относительно `dist/`), без пути/переноса строки — иначе путь удваивается и `spawn ... ENOENT`.

#### Шум в stderr при запуске (не ошибки)

При запуске `npm run desktop` в терминал может сыпаться много предупреждений. Это **не влияет на работу** приложения:

- **`Fontconfig warning: .../48-guessfamily.conf ... invalid attribute/constant`** — системные конфиги fontconfig на Arch/CachyOS с синтаксическими ошибками. Лечится только правкой `/etc/fonts/conf.d/` (системное, вне проекта); визуально шрифты работают нормально.
- GPU-ошибки вида `gbm_pixmap_wayland` / `intel: execbuf ioctl ENOMEM` / `GPU process exited exit_code=134` — **уже подавлены** через `app.disableHardwareAcceleration()` в `desktop/main.js` (на Intel/i915 + Wayland GPU-процесс Electron циклически падал; рендеринг переведён в software-режим, визуально идентично).

### Команды CLI

```sh
zcas status                                    # текущий аккаунт + список (команда по умолчанию)
zcas list                                      # список всех сохранённых аккаунтов
zcas quota                                     # квота текущего аккаунта (всего/использовано/остаток/по моделям)
zcas capture --name "Основной"                 # сохранить текущий логин как снимок
zcas use 2                                      # переключиться на аккаунт №2 (закрывает и перезапускает ZCode)
zcas use a869                                   # по id или префиксу id
zcas rename 2 "Новое имя"
zcas delete 2
zcas rollback                                   # откат к логину до последнего переключения (.last)
zcas kill / zcas launch                         # вручную закрыть / запустить ZCode
```

`<id|номер>` принимает порядковый номер из списка, короткий id или префикс id (например `a869` → `a869314f`).

### Поток работы

1. Войдите в ZCode первым аккаунтом → `zcas capture --name "..."`.
2. Выйдите из ZCode → войдите вторым аккаунтом → снова `capture`.
3. Повторите для всех аккаунтов.
4. Переключайтесь через `zcas status` + `zcas use N`. При ошибке — `zcas rollback`.

### Безопасность (важно)

- **Переключение требует, чтобы ZCode был закрыт**: работающий клиент перезапишет файлы логина. `use` по умолчанию сам завершает (`--force`) и перезапускает ZCode.
- **Автоматический бэкап**: перед каждым `use` текущие файлы логина копируются в `.last/` — доступен `rollback`.
- **Атомарная запись**: пишем через `.tmp` + rename — нет «наполовину записанных» файлов.
- **Самовосстановление при ошибке**: если на этапе замены произошёл сбой, состояние восстанавливается из `.last`.
- **Дедупликация по отпечатку**: повторный `capture` того же аккаунта подскажет, что он уже есть (используйте `--overwrite`, чтобы перезаписать).

### ⚠️ Не запускайте `zcas use` / `kill` / `rollback` из встроенного терминала ZCode

Эти команды завершают процесс ZCode. Если запустить их из терминала, встроенного в сам ZCode, можно убить собственную сессию/терминал. Запускайте из внешнего терминала ОС.

### Перед публикацией репозитория

Убедитесь, что в репозитории **нет** следующего:
- `accounts/`, `.last/`, `browser_profile/` (снимки аккаунтов и состояние логина);
- `credentials.json`, `config.json` (любые копии из `.zcode/v2`);
- `.har`, `.log`, токены, cookie, session;
- `node_modules/`, `desktop/dist-renderer/`, временные скрипты анализа.

Всё это уже в `.gitignore` — но проверяйте `git status` перед коммитом.

### Принцип

Логин ZCode держится в двух файлах (пути см. в `src/paths.js`):
- `credentials.json` — OAuth-токены (`enc:v1:` зашифрованы);
- `config.json` — `apiKey` (JWT в base64, payload содержит `user_id`) для каждого provider.

Вместе они = **один полный логин**. `capture` сохраняет их как снимок, `use` — атомарно заменяет их и перезапускает ZCode. Отпечаток аккаунта (для дедупликации/имени) берётся из `user_id` JWT активного provider.

---

## 友链

- [LINUX DO 社区](https://linux.do/)
