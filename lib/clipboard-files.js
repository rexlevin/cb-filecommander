/**
 * 系统剪贴板：写入「文件」列表
 *
 * 目标：Ctrl+C / Ctrl+X 之后，其它程序粘贴时得到文件本身，而不是绝对路径文本。
 *
 * - Windows：自建剪贴板数据对象，显式提供 Office / WPS / 微信 / 资源管理器需要的全部格式：
 *   CF_HDROP、FileGroupDescriptorW、FileContents（按 lindex 逐个文件）、FileNameW、
 *   Preferred DropEffect、UnicodeText。
 *   其中 FileGroupDescriptorW + FileContents 是 Office / WPS 粘贴文件时读的虚拟文件格式；
 *   这些格式需要按请求延迟渲染并跨进程提供数据，因此由一个常驻 PowerShell 宿主进程持有剪贴板，
 *   Node 侧通过 stdin 下发复制命令，宿主监视父进程，应用退出后自动结束。
 *   宿主不可用时回退为 WinForms DataObject 写入 FileDrop + UnicodeText（微信 / 资源管理器仍可用）。
 * - Linux：由常驻 Python + GTK4 宿主持有剪贴板，同时提供 text/uri-list、text/plain;charset=utf-8（路径）
 *   和 x-special/gnome-copied-files，与 Nautilus / Double Commander 的复制格式一致；
 *   WPS / Office 等只读取其中某一种格式的程序才能粘贴成功。
 *   宿主不可用时回退为 Electron clipboard.writeBuffer 只写 text/uri-list（微信 / 文件管理器可用）。
 * - 其它平台：返回 ok:false，由调用方回退为写入路径文本。
 *
 * 外部粘贴统一按“复制”语义（Preferred DropEffect = DROPEFFECT_COPY），避免外部程序真正移走源文件。
 */
const { app, clipboard } = require('electron');
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// 日志：复用 canbox-core 的 logger（延迟获取，未注入时降级到 console）
// ---------------------------------------------------------------------------
function getLogger() {
    try {
        const corePath = global.__CANBOX_CORE_PATH__;
        if (corePath) {
            const l = require(path.join(corePath, 'lib', 'logger')).get();
            if (l) return l;
        }
    } catch (_) { /* ignore */ }
    return null;
}

function LOG_debug(...args) { const l = getLogger(); l ? l.debug('[clipboard]', ...args) : console.debug('[clipboard]', ...args); }
function LOG_info(...args)  { const l = getLogger(); l ? l.info('[clipboard]', ...args)  : console.info('[clipboard]', ...args); }
function LOG_warn(...args)  { const l = getLogger(); l ? l.warn('[clipboard]', ...args)  : console.warn('[clipboard]', ...args); }
function LOG_error(...args) { const l = getLogger(); l ? l.error('[clipboard]', ...args) : console.error('[clipboard]', ...args); }

const PS_TIMEOUT = 10000;
const HOST_COMMAND_TIMEOUT = 20000;
let tempSeq = 0;
// 连续复制时串行写入，保证后一次的内容最终留在剪贴板里
let winQueue = Promise.resolve();
let windowsHost = null;
let linuxQueue = Promise.resolve();
let linuxHost = null;

// ---------------------------------------------------------------------------
// Windows：常驻 PowerShell 宿主，持有自建的剪贴板数据对象并跑消息泵
// ---------------------------------------------------------------------------
function buildWindowsHostScript(parentPid) {
    return `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

public static class FccbClipboard
{
    internal const short CF_HDROP = 15;
    internal const short CF_UNICODETEXT = 13;
    internal static short FMT_GROUP_DESCRIPTOR;
    internal static short FMT_FILE_CONTENTS;
    internal static short FMT_FILE_NAME_W;
    internal static short FMT_DROP_EFFECT;

    internal const int E_NOTIMPL = unchecked((int)0x80004001);
    internal const int DV_E_FORMATETC = unchecked((int)0x80040064);
    internal const int OLE_E_ADVISENOTSUPPORTED = unchecked((int)0x80040003);

    private const uint GMEM_ZEROINIT = 0x0040;

    private static IDataObject currentClipboard;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint RegisterClipboardFormat(string lpszFormat);

    [DllImport("ole32.dll", PreserveSig = true)]
    private static extern int OleInitialize(IntPtr pvReserved);

    [DllImport("ole32.dll", PreserveSig = true)]
    private static extern int OleSetClipboard([MarshalAs(UnmanagedType.Interface)] IDataObject pDataObj);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalLock(IntPtr hMem);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GlobalUnlock(IntPtr hMem);

    static FccbClipboard()
    {
        FMT_GROUP_DESCRIPTOR = (short)RegisterClipboardFormat("FileGroupDescriptorW");
        FMT_FILE_CONTENTS = (short)RegisterClipboardFormat("FileContents");
        FMT_FILE_NAME_W = (short)RegisterClipboardFormat("FileNameW");
        FMT_DROP_EFFECT = (short)RegisterClipboardFormat("Preferred DropEffect");
    }

    public static int SetFiles(string[] paths)
    {
        int hr = OleInitialize(IntPtr.Zero);
        if (hr < 0) return hr;
        FileListDataObject data = new FileListDataObject(paths);
        currentClipboard = data;
        return OleSetClipboard(data);
    }

    internal static IntPtr AllocGlobal(byte[] data)
    {
        IntPtr handle = GlobalAlloc(GMEM_ZEROINIT, new UIntPtr((uint)data.Length));
        if (handle == IntPtr.Zero) return IntPtr.Zero;
        IntPtr target = GlobalLock(handle);
        if (target == IntPtr.Zero) return handle;
        Marshal.Copy(data, 0, target, data.Length);
        GlobalUnlock(handle);
        return handle;
    }
}

[ComVisible(true)]
public sealed class FileListDataObject : IDataObject
{
    private readonly string[] paths;
    private readonly FORMATETC[] formats;

    public FileListDataObject(string[] filePaths)
    {
        paths = filePaths;
        List<FORMATETC> list = new List<FORMATETC>();
        list.Add(MakeFormat(FccbClipboard.CF_HDROP, -1));
        list.Add(MakeFormat(FccbClipboard.FMT_GROUP_DESCRIPTOR, -1));
        for (int i = 0; i < paths.Length; i++) list.Add(MakeFormat(FccbClipboard.FMT_FILE_CONTENTS, i));
        list.Add(MakeFormat(FccbClipboard.CF_UNICODETEXT, -1));
        list.Add(MakeFormat(FccbClipboard.FMT_FILE_NAME_W, -1));
        list.Add(MakeFormat(FccbClipboard.FMT_DROP_EFFECT, -1));
        formats = list.ToArray();
    }

    private static FORMATETC MakeFormat(short format, int index)
    {
        FORMATETC item = new FORMATETC();
        item.cfFormat = format;
        item.ptd = IntPtr.Zero;
        item.dwAspect = DVASPECT.DVASPECT_CONTENT;
        item.lindex = index;
        item.tymed = TYMED.TYMED_HGLOBAL;
        return item;
    }

    public void GetData(ref FORMATETC format, out STGMEDIUM medium)
    {
        medium = new STGMEDIUM();
        byte[] data = BuildData(format.cfFormat, format.lindex);
        if (data == null) throw new COMException("Format not available", FccbClipboard.DV_E_FORMATETC);
        IntPtr handle = FccbClipboard.AllocGlobal(data);
        if (handle == IntPtr.Zero) throw new COMException("Out of memory", unchecked((int)0x8007000E));
        medium.tymed = TYMED.TYMED_HGLOBAL;
        medium.unionmember = handle;
    }

    public void GetDataHere(ref FORMATETC format, ref STGMEDIUM medium)
    {
        throw new COMException("Not supported", FccbClipboard.E_NOTIMPL);
    }

    public int QueryGetData(ref FORMATETC format)
    {
        return Supports(format.cfFormat, format.lindex) ? 0 : FccbClipboard.DV_E_FORMATETC;
    }

    public int GetCanonicalFormatEtc(ref FORMATETC formatIn, out FORMATETC formatOut)
    {
        formatOut = formatIn;
        return 0;
    }

    public void SetData(ref FORMATETC formatIn, ref STGMEDIUM medium, bool release)
    {
        throw new COMException("Not supported", FccbClipboard.E_NOTIMPL);
    }

    public IEnumFORMATETC EnumFormatEtc(DATADIR direction)
    {
        if (direction != DATADIR.DATADIR_GET) throw new COMException("Not supported", FccbClipboard.E_NOTIMPL);
        return new FormatEnumerator(formats);
    }

    public int DAdvise(ref FORMATETC pFormatetc, ADVF advf, IAdviseSink adviseSink, out int connection)
    {
        connection = 0;
        return FccbClipboard.OLE_E_ADVISENOTSUPPORTED;
    }

    public void DUnadvise(int connection)
    {
        throw new COMException("Not supported", FccbClipboard.OLE_E_ADVISENOTSUPPORTED);
    }

    public int EnumDAdvise(out IEnumSTATDATA enumAdvise)
    {
        enumAdvise = null;
        return FccbClipboard.OLE_E_ADVISENOTSUPPORTED;
    }

    private bool Supports(short format, int index)
    {
        if (format == FccbClipboard.CF_HDROP || format == FccbClipboard.CF_UNICODETEXT ||
            format == FccbClipboard.FMT_FILE_NAME_W || format == FccbClipboard.FMT_DROP_EFFECT ||
            format == FccbClipboard.FMT_GROUP_DESCRIPTOR) return true;
        if (format == FccbClipboard.FMT_FILE_CONTENTS) return index >= -1 && index < paths.Length;
        return false;
    }

    private byte[] BuildData(short format, int index)
    {
        if (format == FccbClipboard.CF_HDROP) return BuildDropFiles();
        if (format == FccbClipboard.FMT_GROUP_DESCRIPTOR) return BuildGroupDescriptor();
        if (format == FccbClipboard.FMT_DROP_EFFECT) return BitConverter.GetBytes((uint)1);
        if (format == FccbClipboard.CF_UNICODETEXT) return ToUtf16Z(string.Join(((char)13).ToString() + (char)10, paths));
        if (format == FccbClipboard.FMT_FILE_NAME_W) return ToUtf16Z(paths[0]);
        if (format == FccbClipboard.FMT_FILE_CONTENTS)
        {
            int position = index < 0 ? 0 : index;
            if (position >= paths.Length) return null;
            string file = paths[position];
            if (!File.Exists(file)) return null;
            return File.ReadAllBytes(file);
        }
        return null;
    }

    private static byte[] ToUtf16Z(string text)
    {
        byte[] raw = Encoding.Unicode.GetBytes(text);
        byte[] result = new byte[raw.Length + 2];
        Array.Copy(raw, result, raw.Length);
        return result;
    }

    private byte[] BuildDropFiles()
    {
        using (MemoryStream stream = new MemoryStream())
        using (BinaryWriter writer = new BinaryWriter(stream))
        {
            writer.Write((uint)20);
            writer.Write(0);
            writer.Write(0);
            writer.Write(0);
            writer.Write(1);
            foreach (string item in paths)
            {
                writer.Write(Encoding.Unicode.GetBytes(item));
                writer.Write((ushort)0);
            }
            writer.Write((ushort)0);
            writer.Flush();
            return stream.ToArray();
        }
    }

    private byte[] BuildGroupDescriptor()
    {
        using (MemoryStream stream = new MemoryStream())
        using (BinaryWriter writer = new BinaryWriter(stream))
        {
            writer.Write((uint)paths.Length);
            foreach (string item in paths) WriteDescriptor(writer, item);
            writer.Flush();
            return stream.ToArray();
        }
    }

    private static void WriteDescriptor(BinaryWriter writer, string filePath)
    {
        const uint FD_ATTRIBUTES = 0x4;
        const uint FD_FILESIZE = 0x40;
        const uint FD_WRITESTIME = 0x20;
        const uint FD_PROGRESSUI = 0x4000;

        uint attributes = 0;
        long length = 0;
        long writeTime = DateTime.UtcNow.ToFileTimeUtc();
        try
        {
            attributes = (uint)File.GetAttributes(filePath);
            if (File.Exists(filePath))
            {
                FileInfo info = new FileInfo(filePath);
                length = info.Length;
                writeTime = info.LastWriteTimeUtc.ToFileTimeUtc();
            }
            else if (Directory.Exists(filePath))
            {
                writeTime = new DirectoryInfo(filePath).LastWriteTimeUtc.ToFileTimeUtc();
            }
        }
        catch
        {
            attributes = 0;
        }

        writer.Write(FD_ATTRIBUTES | FD_FILESIZE | FD_WRITESTIME | FD_PROGRESSUI);
        writer.Write(new byte[16]);
        writer.Write((uint)0);
        writer.Write((uint)0);
        writer.Write((uint)0);
        writer.Write((uint)0);
        writer.Write(attributes);
        writer.Write((ulong)0);
        writer.Write((ulong)0);
        writer.Write((ulong)writeTime);
        writer.Write((uint)(length >> 32));
        writer.Write((uint)(length & 0xFFFFFFFF));

        byte[] name = Encoding.Unicode.GetBytes(Path.GetFileName(filePath));
        if (name.Length > 518)
        {
            byte[] trimmed = new byte[518];
            Array.Copy(name, trimmed, 518);
            name = trimmed;
        }
        writer.Write(name);
        writer.Write(new byte[520 - name.Length]);
    }
}

[ComVisible(true)]
public sealed class FormatEnumerator : IEnumFORMATETC
{
    private readonly FORMATETC[] items;
    private int position;

    public FormatEnumerator(FORMATETC[] source)
    {
        items = source;
        position = 0;
    }

    public void Clone(out IEnumFORMATETC newEnum)
    {
        FormatEnumerator copy = new FormatEnumerator(items);
        copy.position = position;
        newEnum = copy;
    }

    public int Next(int celt, FORMATETC[] rgelt, int[] pceltFetched)
    {
        int fetched = 0;
        while (fetched < celt && position < items.Length)
        {
            rgelt[fetched] = items[position];
            fetched++;
            position++;
        }
        if (pceltFetched != null && pceltFetched.Length > 0) pceltFetched[0] = fetched;
        return fetched == celt ? 0 : 1;
    }

    public int Skip(int celt)
    {
        position += celt;
        if (position > items.Length) position = items.Length;
        return 0;
    }

    public void Reset()
    {
        position = 0;
    }
}
'@
$global:parentPid = ${parentPid}
$global:stdin = [Console]::OpenStandardInput()
$global:buffer = New-Object byte[] 65536
$global:pendingRead = $null
$global:textBuffer = ''
$global:out = [Console]::Out

$readTimer = New-Object System.Windows.Forms.Timer
$readTimer.Interval = 100
$readTimer.add_Tick({
    try {
        if ($null -eq $global:pendingRead) {
            $global:pendingRead = $global:stdin.ReadAsync($global:buffer, 0, $global:buffer.Length)
        }
        if (-not $global:pendingRead.IsCompleted) { return }
        $count = $global:pendingRead.Result
        $global:pendingRead = $null
        if ($count -le 0) {
            [System.Windows.Forms.Application]::ExitThread()
            return
        }
        $global:textBuffer += [System.Text.Encoding]::UTF8.GetString($global:buffer, 0, $count)
        while ($true) {
            $index = $global:textBuffer.IndexOf([string][char]10)
            if ($index -lt 0) { break }
            $line = $global:textBuffer.Substring(0, $index).TrimEnd([char]13)
            $global:textBuffer = $global:textBuffer.Substring($index + 1)
            if (-not $line) { continue }
            $ok = $false
            try {
                $cmd = ConvertFrom-Json $line
                $items = [string[]]$cmd.paths
                $hr = [FccbClipboard]::SetFiles($items)
                if ($hr -eq 0) { $ok = $true } else { $global:out.WriteLine('ERR:' + $hr) }
            } catch {
                $global:out.WriteLine('ERR:EXCEPTION')
            }
            if ($ok) { $global:out.WriteLine('OK') }
            $global:out.Flush()
        }
    } catch {
        [System.Windows.Forms.Application]::ExitThread()
    }
})

$watchTimer = New-Object System.Windows.Forms.Timer
$watchTimer.Interval = 3000
$watchTimer.add_Tick({
    $alive = $true
    try {
        $parent = [System.Diagnostics.Process]::GetProcessById($global:parentPid)
        if ($parent.HasExited) { $alive = $false }
        $parent.Dispose()
    } catch {
        $alive = $false
    }
    if (-not $alive) { [System.Windows.Forms.Application]::ExitThread() }
})

$readTimer.Start()
$watchTimer.Start()
$global:out.WriteLine('READY')
$global:out.Flush()
[System.Windows.Forms.Application]::Run((New-Object System.Windows.Forms.ApplicationContext))
`;
}

function handleHostExit(state) {
    state.exited = true;
    if (windowsHost === state) windowsHost = null;
    if (state.pending) {
        clearTimeout(state.pending.timer);
        const pending = state.pending;
        state.pending = null;
        pending.resolve({ ok: false, error: 'HOST_EXIT' });
    }
}

function handleHostLine(state, line) {
    if (line === 'READY') {
        state.ready = true;
        LOG_debug('clipboard host ready');
        return;
    }
    if (line === 'OK' || line.startsWith('ERR')) {
        if (!state.pending) return;
        clearTimeout(state.pending.timer);
        const pending = state.pending;
        state.pending = null;
        if (line === 'OK') {
            pending.resolve({ ok: true, method: 'virtual-files' });
        } else {
            LOG_warn('clipboard host reported error:', line);
            pending.resolve({ ok: false, error: 'HOST_ERROR' });
        }
        return;
    }
    LOG_debug('clipboard host output:', line);
}

function handleHostData(state, chunk) {
    state.buffer += chunk;
    let index;
    while ((index = state.buffer.indexOf('\n')) >= 0) {
        const line = state.buffer.slice(0, index).replace(/\r$/, '');
        state.buffer = state.buffer.slice(index + 1);
        if (line) handleHostLine(state, line);
    }
}

function createWindowsHost() {
    const encoded = Buffer.from(buildWindowsHostScript(process.pid), 'utf16le').toString('base64');
    let child;
    try {
        child = spawn('powershell.exe', [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-STA',
            '-EncodedCommand',
            encoded
        ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (error) {
        LOG_error('spawn clipboard host failed:', error && error.message);
        return null;
    }

    const state = { child, buffer: '', ready: false, exited: false, pending: null };
    windowsHost = state;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => handleHostData(state, chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => LOG_warn('clipboard host stderr:', String(chunk).trim()));
    child.stdin.on('error', () => { /* 宿主退出时写入会失败，由 exit 统一处理 */ });
    child.on('error', (error) => {
        LOG_error('clipboard host error:', error && error.message);
        handleHostExit(state);
    });
    child.on('exit', (code) => {
        if (code === 0) LOG_debug('clipboard host exited');
        else LOG_warn('clipboard host exited with code:', code);
        handleHostExit(state);
    });
    return state;
}

function killWindowsHost() {
    const state = windowsHost;
    windowsHost = null;
    if (!state) return;
    handleHostExit(state);
    try { state.child.stdin.end(); } catch (_) { /* ignore */ }
    try { state.child.kill(); } catch (_) { /* ignore */ }
}

function writeViaHost(paths) {
    return new Promise((resolve) => {
        let state = windowsHost;
        if (!state || state.exited) state = createWindowsHost();
        if (!state) {
            resolve({ ok: false, error: 'HOST_UNAVAILABLE' });
            return;
        }

        const timer = setTimeout(() => {
            if (state.pending && state.pending.timer === timer) {
                state.pending = null;
                LOG_warn('clipboard host command timed out');
                resolve({ ok: false, error: 'HOST_TIMEOUT' });
            }
        }, HOST_COMMAND_TIMEOUT);
        state.pending = { timer, resolve };

        try {
            state.child.stdin.write(`${JSON.stringify({ paths })}\n`, 'utf8');
        } catch (error) {
            clearTimeout(timer);
            state.pending = null;
            LOG_error('write to clipboard host failed:', error && error.message);
            resolve({ ok: false, error: 'HOST_WRITE_FAILED' });
        }
    });
}

// ---------------------------------------------------------------------------
// Windows 回退：WinForms DataObject 写入 FileDrop + UnicodeText（进程退出后仍有效）
// ---------------------------------------------------------------------------
function buildWindowsScript(jsonPath) {
    const escaped = jsonPath.replace(/'/g, "''");
    return [
        "$ErrorActionPreference = 'Stop'",
        'Add-Type -AssemblyName System.Windows.Forms',
        `$json = [System.IO.File]::ReadAllText('${escaped}', [System.Text.Encoding]::UTF8)`,
        '$paths = [string[]](ConvertFrom-Json $json)',
        '$data = New-Object System.Windows.Forms.DataObject',
        '$data.SetData([System.Windows.Forms.DataFormats]::FileDrop, [string[]]$paths)',
        '$data.SetData([System.Windows.Forms.DataFormats]::UnicodeText, ($paths -join ([string][char]13 + [char]10)))',
        '[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)'
    ].join('; ');
}

function writeWindowsFallback(paths) {
    const jsonPath = path.join(os.tmpdir(), `filecommander-clipboard-${process.pid}-${++tempSeq}.json`);
    return new Promise((resolve) => {
        try {
            fs.writeFileSync(jsonPath, JSON.stringify(paths), 'utf8');
        } catch (error) {
            LOG_error('write clipboard temp file failed:', error && error.message);
            resolve({ ok: false, error: 'CLIPBOARD_FAILED' });
            return;
        }
        const encodedCommand = Buffer.from(buildWindowsScript(jsonPath), 'utf16le').toString('base64');
        const args = [
            '-NoProfile',
            '-NonInteractive',
            '-STA',
            '-EncodedCommand',
            encodedCommand
        ];
        execFile('powershell.exe', args, { windowsHide: true, timeout: PS_TIMEOUT }, (error, stdout, stderr) => {
            try {
                fs.unlinkSync(jsonPath);
            } catch (_) { /* ignore */ }
            if (error) {
                LOG_error('write file list via powershell failed:', error.message, String(stderr || '').trim());
                resolve({ ok: false, error: 'CLIPBOARD_FAILED' });
                return;
            }
            resolve({ ok: true, method: 'hdrop' });
        });
    });
}

function writeWindows(paths) {
    return writeViaHost(paths).then((res) => {
        if (res.ok) return res;
        LOG_warn('virtual file clipboard write failed:', res.error, '- fall back to plain file drop');
        return writeWindowsFallback(paths);
    });
}

function enqueueWindows(paths) {
    const task = winQueue.then(() => writeWindows(paths));
    winQueue = task.then(() => undefined, () => undefined);
    return task;
}

// ---------------------------------------------------------------------------
// Linux：常驻 Python + GTK4 宿主，同时提供多种剪贴板目标
// ---------------------------------------------------------------------------
function buildLinuxHostScript() {
    return `
import json
import os
import sys

import gi
gi.require_version('Gtk', '4.0')
gi.require_version('Gdk', '4.0')
from gi.repository import Gdk, Gio, GLib, Gtk

LF = chr(10)
parentPid = os.getppid()
loop = GLib.MainLoop()


def apply(paths):
    files = [Gio.File.new_for_path(item) for item in paths]
    fileProvider = Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_list(files))
    uris = [item.get_uri() for item in files]
    gnomeData = ('copy' + LF + LF.join(uris)).encode('utf-8')
    gnomeProvider = Gdk.ContentProvider.new_for_bytes('x-special/gnome-copied-files', GLib.Bytes.new(gnomeData))
    clipboard = Gdk.Display.get_default().get_clipboard()
    return clipboard.set_content(Gdk.ContentProvider.new_union([fileProvider, gnomeProvider]))


def readCommand():
    line = sys.stdin.readline()
    if not line:
        return None
    line = line.strip()
    return json.loads(line) if line else {}


def onStdin(fd, condition, *args):
    try:
        command = readCommand()
        if command is None:
            loop.quit()
            return False
        if command:
            apply(command['paths'])
            print('OK', flush=True)
    except Exception as error:
        print('ERR:' + str(error), flush=True)
    return True


def checkParent(*args):
    if os.getppid() != parentPid:
        loop.quit()
        return False
    return True


def main():
    try:
        command = readCommand()
    except Exception as error:
        print('ERR:' + str(error), flush=True)
        return 2
    if command is None or 'paths' not in command:
        print('ERR:NO_PATHS', flush=True)
        return 2
    Gtk.init()
    if not apply(command['paths']):
        print('ERR:SET_CONTENT', flush=True)
        return 3
    print('OK', flush=True)
    GLib.io_add_watch(sys.stdin.fileno(), GLib.IO_IN | GLib.IO_HUP, onStdin)
    GLib.timeout_add_seconds(3, checkParent)
    loop.run()
    return 0


sys.exit(main())
`;
}

function handleLinuxHostExit(state) {
    state.exited = true;
    if (linuxHost === state) linuxHost = null;
    if (state.pending) {
        clearTimeout(state.pending.timer);
        const pending = state.pending;
        state.pending = null;
        pending.resolve({ ok: false, error: 'HOST_EXIT' });
    }
}

function handleLinuxHostLine(state, line) {
    if (line === 'OK' || line.startsWith('ERR')) {
        if (!state.pending) return;
        clearTimeout(state.pending.timer);
        const pending = state.pending;
        state.pending = null;
        if (line === 'OK') pending.resolve({ ok: true, method: 'gtk-multi-format' });
        else {
            LOG_warn('linux clipboard host reported error:', line);
            pending.resolve({ ok: false, error: 'HOST_ERROR' });
        }
        return;
    }
    LOG_debug('linux clipboard host output:', line);
}

function handleLinuxHostData(state, chunk) {
    state.buffer += chunk;
    let index;
    while ((index = state.buffer.indexOf('\n')) >= 0) {
        const line = state.buffer.slice(0, index).replace(/\r$/, '');
        state.buffer = state.buffer.slice(index + 1);
        if (line) handleLinuxHostLine(state, line);
    }
}

function createLinuxHost() {
    let child;
    try {
        child = spawn('python3', ['-u', '-c', buildLinuxHostScript()], {
            stdio: ['pipe', 'pipe', 'pipe']
        });
    } catch (error) {
        LOG_error('spawn linux clipboard host failed:', error && error.message);
        return null;
    }

    const state = { child, buffer: '', exited: false, pending: null };
    linuxHost = state;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => handleLinuxHostData(state, chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => LOG_warn('linux clipboard host stderr:', String(chunk).trim()));
    child.stdin.on('error', () => { /* 宿主退出时写入会失败，由 exit 统一处理 */ });
    child.on('error', (error) => {
        LOG_error('linux clipboard host error:', error && error.message);
        handleLinuxHostExit(state);
    });
    child.on('exit', (code) => {
        if (code === 0) LOG_debug('linux clipboard host exited');
        else LOG_warn('linux clipboard host exited with code:', code);
        handleLinuxHostExit(state);
    });
    return state;
}

function killLinuxHost() {
    const state = linuxHost;
    linuxHost = null;
    if (!state) return;
    handleLinuxHostExit(state);
    try { state.child.stdin.end(); } catch (_) { /* ignore */ }
    try { state.child.kill(); } catch (_) { /* ignore */ }
}

function writeViaLinuxHost(paths) {
    return new Promise((resolve) => {
        let state = linuxHost;
        if (!state || state.exited) state = createLinuxHost();
        if (!state) {
            resolve({ ok: false, error: 'HOST_UNAVAILABLE' });
            return;
        }

        const timer = setTimeout(() => {
            if (state.pending && state.pending.timer === timer) {
                state.pending = null;
                LOG_warn('linux clipboard host command timed out');
                resolve({ ok: false, error: 'HOST_TIMEOUT' });
            }
        }, HOST_COMMAND_TIMEOUT);
        state.pending = { timer, resolve };

        try {
            state.child.stdin.write(`${JSON.stringify({ paths })}\n`, 'utf8');
        } catch (error) {
            clearTimeout(timer);
            state.pending = null;
            LOG_error('write to linux clipboard host failed:', error && error.message);
            resolve({ ok: false, error: 'HOST_WRITE_FAILED' });
        }
    });
}

function writeLinuxFallback(paths) {
    try {
        const uris = paths.map((item) => pathToFileURL(item).href).join('\r\n');
        clipboard.writeBuffer('text/uri-list', Buffer.from(`${uris}\r\n`, 'utf8'));
        return { ok: true, method: 'uri-list' };
    } catch (error) {
        LOG_error('write uri-list to clipboard failed:', error && error.message);
        return { ok: false, error: 'CLIPBOARD_FAILED' };
    }
}

function writeLinux(paths) {
    return writeViaLinuxHost(paths).then((res) => {
        if (res.ok) return res;
        LOG_warn('gtk clipboard host unavailable:', res.error, '- fall back to text/uri-list');
        return writeLinuxFallback(paths);
    });
}

function enqueueLinux(paths) {
    const task = linuxQueue.then(() => writeLinux(paths));
    linuxQueue = task.then(() => undefined, () => undefined);
    return task;
}

/**
 * 把文件列表写入系统剪贴板。
 * 返回 { ok, method? , error? }；ok=false 时调用方应回退为写入路径文本。
 */
function writeFiles(paths) {
    if (!Array.isArray(paths) || !paths.length) return Promise.resolve({ ok: false, error: 'EINVAL' });
    const list = paths.filter((item) => typeof item === 'string' && item);
    if (!list.length) return Promise.resolve({ ok: false, error: 'EINVAL' });

    LOG_debug('write file list:', list.length, 'item(s), platform =', process.platform);

    if (process.platform === 'win32') {
        return enqueueWindows(list).then((res) => {
            if (res.ok) LOG_info('file list written to clipboard:', list.length, 'item(s), method =', res.method);
            else LOG_warn('file list write failed, caller should fall back to text');
            return res;
        });
    }
    if (process.platform === 'linux') {
        return enqueueLinux(list).then((res) => {
            if (res.ok) LOG_info('file list written to clipboard:', list.length, 'item(s), method =', res.method);
            else LOG_warn('file list write failed, caller should fall back to text');
            return res;
        });
    }
    return Promise.resolve({ ok: false, error: 'UNSUPPORTED' });
}

// 应用退出时结束宿主进程；即使异常退出，宿主也会通过父进程监视自动结束
try {
    app.on('will-quit', () => {
        killWindowsHost();
        killLinuxHost();
    });
} catch (_) { /* ignore */ }

module.exports = { writeFiles };
