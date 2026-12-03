/**
 * 文件系统 IPC 注册
 *
 * 渲染层只提交绝对路径与意图；这里统一做参数校验并返回 {ok, error}。
 */
const { ipcMain, shell, app, nativeImage, clipboard, dialog } = require('electron');
const fsp = require('./fsx').promises;
const path = require('path');
const os = require('os');
const { spawn, execSync } = require('child_process');
const listing = require('./listing');
const places = require('./places');
const watch = require('./watch');
const ops = require('./ops');
const dirsize = require('./dirsize');
const apps = require('./apps');
const { isNativeExecutable } = require('./exec');
const transfer = require('./transfer');
const clipboardFiles = require('./clipboard-files');
const { validateName, nameExists } = require('./names');
const { expandPath, isAbsolutePath } = require('./paths');

// ---------------------------------------------------------------------------
// 文件图标缓存（主进程内）
// 系统对同一扩展名/目录/链接，图标通常是一样的——按 kind+ext 做 key，大幅减少 getFileIcon 调用。
// 但 exe/lnk 等图标由具体文件决定，必须按完整路径缓存，否则会互相串图标。
// ---------------------------------------------------------------------------
const ICON_CACHE = new Map();
const ICON_PENDING = new Map();   // 正在 fetch 的 Promise，用于并发合并

// 图标随具体文件变化、不能按扩展名共享的类型
const PATH_KEYED_ICON_EXTS = new Set([
    '.exe', '.lnk', '.url', '.ico', '.msi', '.appref-ms', '.scr', '.cpl'
]);

function iconCacheKey(kind, filePath) {
    if (kind === 'dir') return 'dir::';
    if (kind === 'link') return `link::${filePath.toLowerCase()}`;
    if (kind === 'file') {
        const ext = path.extname(filePath).toLowerCase();
        if (PATH_KEYED_ICON_EXTS.has(ext)) return `file::${ext}::${filePath.toLowerCase()}`;
        return `file::${ext}`;
    }
    return 'other::';
}

/**
 * Linux 下 Electron 的系统图标由 Chromium 按“扩展名 → MIME”查表决定：
 * 大小写敏感、无扩展名一律失败（符号链接则沿用目标路径的扩展名）。
 * 失败后用扩展名小写化的探针路径重试——Chromium 只依据扩展名查图标，路径本身无需存在。
 */
async function loadSystemIcon(kind, filePath) {
    // Linux 下符号链接按目标解析，与 GTK/文件管理器一致（显示目标图标）
    let iconPath = filePath;
    if (process.platform === 'linux' && kind === 'link') {
        try {
            iconPath = await fsp.realpath(filePath);
        } catch (error) {
            // 目标不可访问时退回链接自身路径
        }
    }

    const candidates = [iconPath];
    if (process.platform === 'linux') {
        const ext = path.extname(iconPath).toLowerCase();
        if (ext) {
            const probe = path.join(os.tmpdir(), `.filecommander-icon-probe${ext}`);
            if (probe !== iconPath) candidates.push(probe);
        }
    }

    for (const candidate of candidates) {
        try {
            const img = await app.getFileIcon(candidate, { size: 'normal' });
            if (!img.isEmpty()) return img.toDataURL();
        } catch (error) {
            // 继续尝试下一个候选路径
        }
    }
    return null;
}

async function fetchIconForEntry(kind, filePath) {
    // Windows 下 app.getFileIcon 对目录会返回驱动器图标（图标错误），
    // 因此仅在 Windows 上跳过系统图标，由渲染层统一使用自绘文件夹图标；
    // Linux/macOS 的系统目录图标正常，继续沿用系统图标。
    if (process.platform === 'win32' && kind === 'dir') return { key: 'dir::', dataUrl: null };

    const key = iconCacheKey(kind, filePath);
    if (ICON_CACHE.has(key)) return { key, dataUrl: ICON_CACHE.get(key) };
    if (ICON_PENDING.has(key)) return ICON_PENDING.get(key);

    // 指向目录的链接/联接（Windows 兼容性联接如 Application Data、Cookies）
    // 与目录同理：getFileIcon 会返回驱动器图标，统一交给渲染层自绘。
    // 仅 Windows 需要（Linux/macOS 的符号链接图标由系统正常提供，保持不变）。
    if (process.platform === 'win32' && kind === 'link') {
        try {
            const target = await fsp.stat(filePath);
            if (target.isDirectory()) {
                ICON_CACHE.set(key, null);
                return { key, dataUrl: null };
            }
        } catch (error) {
            // 目标不可访问时保留系统图标
        }
    }

    const promise = (async () => {
        try {
            const dataUrl = await loadSystemIcon(kind, filePath);
            ICON_CACHE.set(key, dataUrl);
            return { key, dataUrl };
        } catch (err) {
            // 路径不存在或权限不足时，按 kind+ext 返回通用 fallback
            ICON_CACHE.set(key, null);
            return { key, dataUrl: null };
        } finally {
            ICON_PENDING.delete(key);
        }
    })();

    ICON_PENDING.set(key, promise);
    return promise;
}

function spawnDetached(command, args, options = {}) {
    return new Promise((resolve) => {
        try {
            const child = spawn(command, args, { detached: true, stdio: 'ignore', ...options });
            child.on('error', (error) => {
                resolve({ ok: false, error: 'OPEN_FAILED', detail: error.message });
            });
            child.unref();
            resolve({ ok: true });
        } catch (error) {
            resolve({ ok: false, error: 'OPEN_FAILED', detail: error.message });
        }
    });
}

/**
 * 打开文件：Linux 下带执行位的 ELF/AppImage（含指向它们的符号链接）直接启动；
 * 其余（脚本、文档等）交给系统默认关联（shell.openPath → xdg-open）。
 *
 * 不能把可执行文件交给 xdg-open：
 *   - application/vnd.appimage 常被关联到 gnome-disk-image-mounter，只挂载不运行；
 *   - 无扩展名的 ELF 符号链接会解析成 application/x-executable，没有默认程序。
 * 两者都表现为“按回车/F4 毫无反应”，与系统文件管理器/Double Commander 的直接运行行为不一致。
 *
 * 也不把所有带执行位的文件都直接启动：shell 脚本在本机关联到 vim，
 * 系统文件管理器里按回车是打开编辑器，而不是在后台静默执行脚本。
 */
async function openTarget(target) {
    if (process.platform === 'linux') {
        let stat = null;
        try {
            stat = await fsp.stat(target);
        } catch (error) {
            // 目标不可访问时保持 shell.openPath 的错误语义
        }
        const runnable = stat
            && stat.isFile()
            && (Number(stat.mode) & 0o111) !== 0
            && await isNativeExecutable(target);
        if (runnable) {
            // cwd 设为文件所在目录，相对资源才能按预期解析
            return spawnDetached(target, [], { cwd: path.dirname(target) });
        }
    }
    const detail = await shell.openPath(target);
    return detail ? { ok: false, error: 'OPEN_FAILED', detail } : { ok: true };
}

function registerIpc({ send, getWindow }) {
    const sendEvent = (channel, payload) => send(channel, payload);
    transfer.init({ send: sendEvent });

    // -----------------------------------------------------------------------
    // 文件图标（系统原生）
    // -----------------------------------------------------------------------
    ipcMain.handle('filecommander.getFileIcons', async (_event, payload) => {
        const paths = Array.isArray(payload) ? payload : (payload && payload.paths) || [];
        if (!paths.length) return {};
        const results = await Promise.all(paths.map((p) => (
            fetchIconForEntry(p.kind, p.path).then(({ dataUrl }) => ({
                path: p.path,
                kind: p.kind,
                dataUrl
            }))
        )));
        const map = {};
        for (const r of results) map[r.path] = r.dataUrl;
        return map;
    });

    ipcMain.handle('filecommander.listDir', (_event, payload) => {
        const dir = payload && payload.dir;
        if (!isAbsolutePath(dir)) return { ok: false, dir, error: 'EINVAL' };
        return listing.listDir({ dir, showHidden: !!(payload && payload.showHidden) }, sendEvent);
    });

    ipcMain.handle('filecommander.listCancel', (_event, payload) => {
        const token = payload && typeof payload === 'object' ? payload.token : payload;
        listing.cancel(token);
        return { ok: true };
    });

    ipcMain.handle('filecommander.path.expand', (_event, payload) => {
        const input = payload && payload.input;
        const baseDir = payload && payload.baseDir;
        if (typeof input !== 'string' || !input.trim()) return { ok: false, error: 'EINVAL' };
        return expandPath(input, isAbsolutePath(baseDir) ? baseDir : app.getPath('home'));
    });

    ipcMain.handle('filecommander.places.list', () => places.listPlaces());

    ipcMain.handle('filecommander.fs.freeSpace', async (_event, payload) => {
        const dir = payload && payload.path;
        if (!isAbsolutePath(dir)) return { ok: false };
        try {
            const stat = await fsp.statfs(dir);
            return {
                ok: true,
                free: Number(stat.bavail) * Number(stat.bsize),
                total: Number(stat.blocks) * Number(stat.bsize)
            };
        } catch (error) {
            return { ok: false };
        }
    });

    ipcMain.handle('filecommander.openPath', async (_event, payload) => {
        const target = payload && payload.path;
        if (!isAbsolutePath(target)) return { ok: false, error: 'EINVAL' };
        try {
            await fsp.stat(target);
        } catch (error) {
            return { ok: false, error: error.code || 'ENOENT' };
        }
        return openTarget(target);
    });

    /**
     * 用指定的外部程序打开文件。
     * program 为空或 'system' 时退化到 shell.openPath（系统默认）。
     * 否则使用 child_process.spawn 直接调用（支持 PATH 中的命令如 vim/code）。
     */
    ipcMain.handle('filecommander.openWith', async (_event, payload) => {
        const target = payload && payload.path;
        const program = payload && payload.program;
        if (!isAbsolutePath(target)) return { ok: false, error: 'EINVAL' };
        try {
            await fsp.stat(target);
        } catch (error) {
            return { ok: false, error: error.code || 'ENOENT' };
        }
        if (!program || program === 'system') {
            return openTarget(target);
        }
        return new Promise((resolve) => {
            try {
                // Windows 下仅裸命令或 .bat/.cmd 需要 shell；绝对路径直接 spawn，
                // 避免含空格的程序路径被 shell 拆开
                const isWin = process.platform === 'win32';
                const needsShell = isWin && (!path.isAbsolute(program) || /\.(bat|cmd)$/i.test(program));
                const shellOpt = needsShell ? { shell: true, windowsHide: true } : {};
                // macOS 的程序包（.app）不能直接 spawn，交给 open -a 启动
                const isMacApp = process.platform === 'darwin' && /\.app$/i.test(program);
                const command = isMacApp ? 'open' : program;
                const args = isMacApp ? ['-a', program, target] : [target];
                const child = spawn(command, args, {
                    ...shellOpt,
                    detached: true,
                    stdio: 'ignore'
                });
                child.on('error', (err) => {
                    resolve({ ok: false, error: 'OPEN_FAILED', detail: err.message });
                });
                child.unref();
                resolve({ ok: true });
            } catch (error) {
                resolve({ ok: false, error: 'OPEN_FAILED', detail: error.message });
            }
        });
    });

    /**
     * 弹出系统文件选择框，让用户挑选一个可执行程序。
     * 返回 { ok: true, path }；用户取消返回 { ok: false, error: 'CANCELLED' }。
     */
    ipcMain.handle('filecommander.chooseProgram', async (_event, payload) => {
        const title = payload && typeof payload.title === 'string' ? payload.title : undefined;
        const options = { title, properties: ['openFile'] };
        if (process.platform === 'win32') {
            options.filters = [
                { name: 'Programs', extensions: ['exe', 'bat', 'cmd', 'com'] },
                { name: 'All Files', extensions: ['*'] }
            ];
        }
        try {
            const win = typeof getWindow === 'function' ? getWindow() : null;
            const result = win && !win.isDestroyed()
                ? await dialog.showOpenDialog(win, options)
                : await dialog.showOpenDialog(options);
            if (!result || result.canceled || !result.filePaths.length) {
                return { ok: false, error: 'CANCELLED' };
            }
            return { ok: true, path: result.filePaths[0] };
        } catch (error) {
            return { ok: false, error: 'DIALOG_FAILED', detail: error.message };
        }
    });

    /**
     * 枚举系统中可用于「打开方式」的应用程序（Linux 桌面入口）。
     */
    ipcMain.handle('filecommander.apps.list', () => apps.listApps());

    /**
     * 用桌面入口（.desktop）打开文件，供「打开方式」中直接选择应用时使用。
     */
    ipcMain.handle('filecommander.openWithApp', async (_event, payload) => {
        const target = payload && payload.path;
        const appId = payload && payload.appId;
        if (!isAbsolutePath(target) || typeof appId !== 'string' || !appId) {
            return { ok: false, error: 'EINVAL' };
        }
        try {
            await fsp.stat(target);
        } catch (error) {
            return { ok: false, error: error.code || 'ENOENT' };
        }
        return apps.launch(appId, target);
    });

    /**
     * 按平台自动检测系统终端程序（留空配置时使用）。
     * 返回终端命令名，找不到返回 null。
     */
    function detectTerminal() {
        const platform = process.platform;
        const candidates = platform === 'win32'
            ? ['wt.exe', 'cmd.exe', 'powershell.exe']
            : platform === 'darwin'
                ? ['open']
                : ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xfce4-terminal',
                   'alacritty', 'tilix', 'xterm', 'lxterminal'];
        for (const cmd of candidates) {
            try {
                // Windows 上 cmd.exe 等系统命令不需要 which
                if (platform === 'win32') {
                    if (['cmd.exe', 'powershell.exe'].includes(cmd)) return cmd;
                }
                const out = execSync(`which ${cmd} 2>/dev/null`, { encoding: 'utf8' }).trim();
                if (out) return out;
            } catch (_) { /* 找不到就继续 */ }
        }
        return null;
    }

    /**
     * 打开终端并定位到指定目录。
     * 渲染层传 { dir, terminal }，terminal 为空时自动检测。
     * 使用 shell 包装确保所有终端类型都能 cd 到目标目录。
     */
    ipcMain.handle('filecommander.openTerminal', async (_event, payload) => {
        const dir = payload && payload.dir;
        let terminal = payload && payload.terminal;
        if (!isAbsolutePath(dir)) return { ok: false, error: 'EINVAL' };
        try {
            await fsp.stat(dir);
        } catch (error) {
            return { ok: false, error: error.code || 'ENOENT' };
        }

        // 自动检测终端
        if (!terminal) terminal = detectTerminal();
        if (!terminal) {
            // 实在找不到就退化用 shell.openPath(dir)——会用系统文件管理器打开目录
            return { ok: false, error: 'NO_TERMINAL' };
        }

        return new Promise((resolve) => {
            try {
                const platform = process.platform;
                let child;

                if (platform === 'darwin') {
                    // macOS：用 open -a Terminal 打开 Terminal.app 并 cd 到目标目录
                    // open -a Terminal 只打开应用不指定目录，需先 cd 再启动
                    const cmd = `open -a Terminal "${dir.replace(/"/g, '\\"')}"`;
                    child = spawn('/bin/sh', ['-c', cmd], { detached: true, stdio: 'ignore' });
                } else if (platform === 'win32') {
                    // Windows：wt.exe -d dir 或 cmd.exe /c start /d dir
                    const escaped = dir.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
                    if (terminal.toLowerCase().includes('wt.exe')) {
                        child = spawn(terminal, ['-d', dir], {
                            detached: true, stdio: 'ignore', windowsHide: false
                        });
                    } else {
                        const cmd = `start /d "${escaped}" ${terminal}`;
                        child = spawn('cmd.exe', ['/c', cmd], {
                            detached: true, stdio: 'ignore', windowsHide: false, shell: true
                        });
                    }
                } else {
                    // Linux：统一用 bash -c "cd dir && exec terminal"
                    // exec 会替换 bash 进程为终端进程，避免额外 shell 残留
                    const quoted = dir.replace(/"/g, '\\"');
                    // 处理终端可能带参数的情况（如 "gnome-terminal" vs "gnome-terminal --profile=default"）
                    const parts = terminal.split(/\s+/);
                    const prog = parts[0];
                    const argsPart = parts.slice(1).join(' ');
                    const cmd = argsPart
                        ? `cd "${quoted}" && exec ${prog} ${argsPart}`
                        : `cd "${quoted}" && exec ${prog}`;
                    child = spawn('/bin/sh', ['-c', cmd], {
                        detached: true, stdio: 'ignore'
                    });
                }

                child.on('error', (err) => {
                    resolve({ ok: false, error: 'OPEN_FAILED', detail: err.message });
                });
                child.unref();
                resolve({ ok: true });
            } catch (error) {
                resolve({ ok: false, error: 'OPEN_FAILED', detail: error.message });
            }
        });
    });

    ipcMain.handle('filecommander.watch.set', (_event, payload) => {
        watch.setWatches(payload && payload.dirs, sendEvent);
        return { ok: true };
    });

    // -----------------------------------------------------------------------
    // 新建 / 重命名 / 属性
    // -----------------------------------------------------------------------
    ipcMain.handle('filecommander.path.validateName', async (_event, payload) => {
        const parent = payload && payload.parent;
        const kind = payload && payload.kind === 'dir' ? 'dir' : 'file';
        if (!isAbsolutePath(parent)) return { ok: false, error: 'EINVAL' };
        const checked = validateName(payload && payload.name, kind);
        if (!checked.ok) return checked;
        if (await nameExists(parent, payload.name)) return { ok: false, error: 'EEXIST' };
        return { ok: true };
    });

    ipcMain.handle('filecommander.mkdir', (_event, payload) => ops.mkdir(payload || {}));
    ipcMain.handle('filecommander.createFile', (_event, payload) => ops.createFile(payload || {}));
    ipcMain.handle('filecommander.rename', (_event, payload) => ops.rename(payload || {}));
    ipcMain.handle('filecommander.fs.properties', (_event, payload) => (
        ops.properties(payload || {})
    ));
    ipcMain.handle('filecommander.fs.sizeStart', (_event, payload) => (
        dirsize.start(payload || {}, sendEvent)
    ));
    ipcMain.handle('filecommander.fs.sizeCancel', (_event, payload) => (
        dirsize.cancel(payload && payload.jobId)
    ));

    // -----------------------------------------------------------------------
    // 复制 / 移动
    // -----------------------------------------------------------------------
    ipcMain.handle('filecommander.transfer.start', (_event, payload) => transfer.start(payload || {}));
    ipcMain.handle('filecommander.transfer.respond', (_event, payload) => (
        transfer.respond(payload || {})
    ));
    ipcMain.handle('filecommander.transfer.cancel', (_event, payload) => (
        transfer.cancel(payload && payload.taskId)
    ));
    ipcMain.handle('filecommander.transfer.list', () => transfer.list());

    ipcMain.handle('filecommander.openExternal', async (_event, payload) => {
        const url = payload && payload.url;
        if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return { ok: false, error: 'EINVAL' };
        try {
            await shell.openExternal(url);
            return { ok: true };
        } catch (error) {
            return { ok: false, error: 'OPEN_FAILED' };
        }
    });

    // -----------------------------------------------------------------------
    // 系统剪贴板（文本路径互操作）
    // -----------------------------------------------------------------------
    ipcMain.handle('filecommander.clipboard.writeText', (_event, payload) => {
        const text = payload && typeof payload.text === 'string' ? payload.text : '';
        clipboard.writeText(text);
        return { ok: true };
    });

    ipcMain.handle('filecommander.clipboard.readText', () => ({
        ok: true,
        text: clipboard.readText()
    }));

    // 把文件列表写入系统剪贴板，供微信 / Office / 资源管理器等程序粘贴文件本身
    ipcMain.handle('filecommander.clipboard.writeFiles', async (_event, payload) => {
        const paths = payload && Array.isArray(payload.paths)
            ? payload.paths.filter((item) => isAbsolutePath(item))
            : [];
        if (!paths.length) return { ok: false, error: 'EINVAL' };
        return clipboardFiles.writeFiles(paths);
    });

    // -----------------------------------------------------------------------
    // 在系统文件管理器中显示
    // -----------------------------------------------------------------------
    ipcMain.handle('filecommander.showInFolder', (_event, payload) => {
        const target = payload && payload.path;
        if (!isAbsolutePath(target)) return { ok: false, error: 'EINVAL' };
        try {
            shell.showItemInFolder(target);
            return { ok: true };
        } catch (error) {
            return { ok: false, error: 'OPEN_FAILED' };
        }
    });

    // -----------------------------------------------------------------------
    // 拖拽：渲染层发起原生拖拽（拖出到系统）
    // -----------------------------------------------------------------------
    ipcMain.on('filecommander.drag.start', (event, payload) => {
        const paths = payload && Array.isArray(payload.paths) ? payload.paths : [];
        if (!paths.length || !event.sender || !event.sender.startDrag) return;
        const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'public', 'logo.png'));
        try {
            event.sender.startDrag({ files: paths, icon: icon.isEmpty() ? undefined : icon });
        } catch (err) {
            // 拖拽启动失败静默处理
        }
    });
}

module.exports = { registerIpc };
