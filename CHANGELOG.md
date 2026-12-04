# Changelog

本文件记录项目的所有版本变更。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/)。

## [0.2.3] - 2026-12-04

### fix | 问题修复 / Bug Fixes

修复弹层拖动定位漂移：按住标题栏二次拖动时弹层不再跳回原位，始终跟随鼠标

Fix popup drag drift: dragging the title bar a second time no longer snaps back and the dialog keeps following the pointer

### docs | 文档 / Documentation

清理 CHANGELOG 首行多余内容

Remove stray leading line from CHANGELOG

### chore | 维护 / Maintenance

补充 package.json 中的仓库与问题反馈配置字段

Add repository and issue tracker fields to package.json

## [0.2.2] - 2026-12-03

### feat | 新功能 / Features

复制 / 剪切文件时改为把文件列表本身写入系统剪贴板，微信、Office / WPS 等程序粘贴得到的是文件，而不再是绝对路径文本
Linux 下由常驻宿主同时提供 text/uri-list、纯文本路径与 x-special/gnome-copied-files 等多种格式，与系统文件管理器的复制行为一致；GTK4 不可用时自动回退为 text/uri-list
Windows 下显式提供 CF_HDROP、FileGroupDescriptorW、FileContents、Preferred DropEffect 等格式，兼容资源管理器、微信与 Office 的粘贴

Copy / Cut now writes the file list itself to the system clipboard, so WeChat, Office / WPS and other programs paste the files instead of absolute paths
On Linux a resident helper offers text/uri-list, plain-text paths and x-special/gnome-copied-files at once, matching the system file manager, and falls back to text/uri-list when GTK4 is unavailable
On Windows the clipboard data object explicitly provides CF_HDROP, FileGroupDescriptorW, FileContents and Preferred DropEffect for Explorer, WeChat and Office

### style | 样式 / Styling

文件列表中的文件名悬停时显示完整名称的悬浮提示

File names in the list now show the full name in a tooltip on hover

### docs | 文档 / Documentation

更新任务栏模块注释，补充多平台适配与图标来源说明

Updated taskbar module comments with multi-platform notes and icon sources

## [0.2.1] - 2026-12-02

### feat | 新功能 / Features

设置改为独立窗口，可通过 Ctrl+, 或菜单「工具 → 设置」打开，不再以主窗口内的遮罩弹层呈现；「关于」也在同一窗口的对应分区展示
设置窗口与主窗口实时同步主题、语言、字体等变更，可用 Esc 或系统标题栏关闭
所有弹层支持按住标题栏拖动，拖动范围限制在主窗口内，窗口缩小后自动把弹层收回可视区域

Settings now opens in a dedicated window (Ctrl+, or Tools → Settings) instead of an in-window overlay; About is shown in the same window
The settings window stays in sync with the main window for theme, language, fonts and other changes, and can be closed with Esc or the native title bar
All dialogs can be dragged by their title bar, constrained within the main window and re-clamped into view when the window is resized

## [0.2.0] - 2026-12-01

### feat | 新功能 / Features

文件列表按目录记住滚动位置，进入或返回目录时恢复上次的视图位置
返回上级（Backspace / 返回按钮）后定位到刚离开的子目录所在屏，不再跳回列表顶部

Remember the scroll position per directory and restore the previous view when entering or leaving it
Returning to the parent directory (Backspace / Up) now shows the screen where the child directory you just left is located, instead of jumping back to the top

### fix | 问题修复 / Bug Fixes

修复快速搜索框出现后，定位到的目录被列表底部裁掉看不见的问题（新增的搜索栏会压缩列表高度）
聚焦滚动改为在列表渲染完成后执行，避免目录切换瞬间因列表高度不足而把滚动位置截断为顶部

Fix the located entry being clipped by the bottom of the list when the quick search bar appears, since the new bar reduces the list height
Run focus scrolling after the list is rendered, so the scroll position is no longer truncated to the top when switching directories

## [0.1.9] - 2026-11-27

### fix | 问题修复 / Bug Fixes

修复 Linux 下 AppImage 按 Enter/F4 无反应：带执行位的 ELF 二进制改为直接启动，不再交给 xdg-open（application/vnd.appimage 被关联到 gnome-disk-image-mounter，只会挂载镜像）
修复指向 AppImage 的无扩展名符号链接按 Enter/F4 无反应：跟随链接识别 ELF 后直接运行
移除可执行文件打开前的“确定要执行吗”确认框，与系统文件管理器/Double Commander 的直接运行行为保持一致
bash 脚本等文本可执行文件仍按系统关联打开（本机为 vim 编辑器），不会被静默放到后台执行

Fix AppImage doing nothing on Enter/F4 on Linux: ELF binaries with the executable bit are now launched directly instead of going through xdg-open (application/vnd.appimage is associated with gnome-disk-image-mounter, which only mounts the image)
Fix extensionless symlinks to an AppImage doing nothing on Enter/F4 by following the link and detecting ELF before launching
Remove the "Are you sure you want to run?" confirmation for executables, matching the direct-run behavior of system file managers and Double Commander
Text executables such as bash scripts still open through the system association (vim on this machine) instead of being silently executed in the background

## [0.1.8] - 2026-11-25

### feat | 新功能 / Features

右键菜单新增“打开方式（W）”，可从系统已安装应用中选择，也可通过文件选择框指定任意程序
应用程序列表支持模糊搜索，搜索结果默认选中第一项，回车即可直接打开
支持按文件扩展名记住打开方式，勾选“总是用于该文件类型”后仅影响 F4 打开，不影响 Enter
支持恢复某类文件的系统默认打开方式，且不会被全局外部编辑器设置覆盖

Add "Open With (W)" to the context menu, choosing from installed applications or browsing for any program
Support fuzzy search in the application list, with the first result selected by default and Enter to open
Remember the opening method per file extension; "Always use for .ext" affects F4 only, not Enter
Allow restoring the system default for a file type, overriding the global external editor setting

## [0.1.7] - 2026-11-16

### feat | 新功能 / Features

新增“更新内容”弹窗，APP 升级后首次启动展示自上个版本以来的变更
Linux 下文件与文件夹图标优先使用系统原生图标，修复大写扩展名与无扩展名文件（如 .AppImage、可执行符号链接）图标错误
新建标签页（Ctrl+T 或菜单）插入到当前标签页之后
复制/移动冲突弹窗支持 R/S/O/C 快捷键与左右键切换，默认选中“覆盖”
冲突选择“重命名”改为与同目录复制一致的 copy1_原文件名 命名

Add a "What's New" dialog shown on the first launch after an APP upgrade
Use native system icons for files and folders on Linux, fixing icons for uppercase extensions and extensionless files (.AppImage, executable symlinks)
Insert new tabs (Ctrl+T or menu) right after the current tab
Support R/S/O/C shortcuts and left/right navigation in the copy/move conflict dialog, with "Overwrite" selected by default
Name conflicts resolved by "Rename" now use copy1_name, matching same-directory copy

### build | 构建 / Build

打包产物包含 CHANGELOG.md，.canbox-app 声明 requires.whatsNew 能力与最低 canbox-core 版本

Include CHANGELOG.md in the package and declare the whatsNew requirement in .canbox-app

## [0.1.6] - 2026-11-15

### feat | 新功能 / Features

新增 Windows 任务栏快捷方式集成功能，修复固定图标异常问题
新增 folder-link 图标及链接类型文件的图标判断逻辑
针对 Windows 平台优化链接图标显示及相关兼容逻辑
新增删除后焦点处理逻辑，支持刷新时指定焦点路径

Add Windows taskbar shortcut integration and fix pinned icon issues
Add a folder-link icon and icon detection for link-type files
Improve link icon rendering and related compatibility logic on Windows
Add post-delete focus handling and support specifying the focus path on refresh

### fix | 问题修复 / Bug Fixes

修复目录图标在 Windows 下显示错误的问题，并添加页面加载失败时的兜底显示逻辑
修复 Windows 任务栏快捷方式启动错位问题
修复窗口启动时白屏问题，改为首帧渲染完成后再显示窗口
修复 Windows 兼容性联接无法列目录的问题
修复文件夹 Alt+Enter 不显示大小的问题

Fix incorrect directory icons on Windows and add a fallback view for page load failures
Fix misaligned launches from Windows taskbar shortcuts
Fix the white screen at startup by showing the window after the first frame renders
Fix Windows junction links failing to list directory contents
Fix Alt+Enter not showing folder size

### refactor | 重构 / Refactoring

移除 PowerShell 脚本，改用 Electron 原生 API 处理任务栏快捷方式

Remove the PowerShell script and handle taskbar shortcuts with native Electron APIs

### build | 构建 / Build

版本号更新至 0.1.6

Bump version to 0.1.6

## [0.1.5] - 2026-11-13

### feat | 新功能 / Features

同一 tab 内复制粘贴时直接生成 copy1_原文件名、copy2_原文件名 副本，不再弹出信息拥挤的冲突选择框

Copy-paste within the same tab now creates copy1_name, copy2_name copies directly instead of showing a crowded conflict dialog

返回上一级后自动将刚离开的目录设为选中状态，Delete、F5、F6、Alt+Enter、Ctrl+C 等操作可直接生效

The directory you just left is now actually selected after going up, so Delete, F5, F6, Alt+Enter and Ctrl+C work immediately

### fix | 问题修复 / Bug Fixes

修复 .asar 文件被当作目录展开、复制和移动异常的问题，文件操作改用 original-fs

Fix .asar archives being treated as directories and failing on copy/move by using original-fs for file operations

修复同一目录内移动会先删除源文件、存在丢失风险的问题，现在直接跳过

Fix in-directory move deleting the source file first and risking data loss; it is now a no-op

### style | 样式 / Styling

重做 logo 为接近满版的构图，四周仅保留约 2.3% 边距，参考 Double Commander 的图标风格

Rework the logo into a nearly full-bleed composition with only ~2.3% margin, following Double Commander's icon style

## [0.1.4] - 2026-11-11

### fix | 问题修复 / Bug Fixes

修复 Shift+F4 被误判为 F4（外部编辑器打开），导致无法新建文件并提示"请先选择文件或文件夹"的问题

Fix Shift+F4 being treated as plain F4 (open with external editor), which blocked new-file creation and showed "please select a file or folder"

### style | 样式 / Styling

活动面板的地址栏增加强调色淡底，强化聚焦标识

Add accent-tinted background to the active pane's path bar for a clearer focus indicator

快速搜索输入框由悬浮覆盖改为占用独立行，长文件列表时不再遮挡最后一行

Quick search bar now occupies its own row instead of overlaying the list, so the last row is no longer obscured in long file lists

## [0.1.3] - 2026-11-11

### feat | 新功能 / Features

新增 F9 快捷键打开当前激活 tab 所在目录的终端，可在设置中指定外部终端程序（未指定时自动检测系统默认终端）

Add F9 shortcut to open terminal in the active tab's directory, with configurable external terminal setting (auto-detects system default when unspecified)

新增行高自动跟随文件面板字号的设置项，字号变更时行高自适应调整

Add auto-follow row height option for file panel font size — row height adjusts automatically when font size changes

为 openDir 新增加载完成后自动聚焦指定 entry 的功能，goUp/goBack/goForward 导航时自动聚焦刚离开的目录

Add focusOnEntry option to openDir — goUp/goBack/goForward navigation auto-focuses the entry just navigated away from

新增跨平台系统级复制（cp -a / robocopy）和删除（rm -rf / rmdir /s）方法，替代 Node.js 逐文件流式操作，解决跨分区移动失败、权限丢失等问题

Add cross-platform system-level copy (cp -a / robocopy) and delete (rm -rf / rmdir /s) to replace Node.js streaming ops, fixing cross-device move failures and permission loss

### fix | 问题修复 / Bug Fixes

修复同分区复制文件时可执行权限丢失，copyFile 新增 chmod 保留源文件 mode

Fix executable permission loss on same-device copy — copyFile now preserves source mode via chmod

修复目录切换后快速搜索无法聚焦命中项的竞态问题

Fix quick search race condition after directory switch where matches couldn't be focused

修复粘贴无反应（IPC 结构化克隆拒绝 Pinia Proxy）、剪切粘贴报"路径无效"（cut→move 映射缺失）、刷新不恢复剪切变色等问题

Fix paste silently failing (IPC structured clone rejecting Pinia Proxy), cut-paste showing "invalid path" (missing cut→move mapping), and refresh not clearing cut visual markers

### perf | 性能优化 / Performance

优化文件目录变化监听防抖时间从 500ms 降至 200ms，文件变更后面板刷新更快

Reduce directory watch debounce from 500ms to 200ms for faster panel refresh after file changes

### chore | 维护 / Maintenance

更新版本号至 0.1.3

Bump version to 0.1.3

## [0.1.2] - 2026-11-11

### feat | 新功能 / Features

F4 快捷键使用外部编辑器打开文件，可在设置的"行为"分区配置编辑器路径（留空回退系统默认）
右键菜单新增"用外部编辑器打开"入口
剪贴板粘贴操作增加成功与失败提示，错误可见

F4 opens the focused file with an external editor, configurable in Settings > Behavior (falls back to system default when empty)
Context menu gains an "Open with External Editor" entry
Paste operations now show success/failure toasts with visible errors

### fix | 问题修复 / Bug Fixes

修复 Ctrl+V 与右键粘贴完全无反应的问题（IPC 响应式对象无法克隆导致静默失败）
修复剪切粘贴报"路径无效"的问题（剪贴板 cut 模式未映射为传输操作 move）
修复剪切后文件变色、Ctrl+R 或"刷新"后无法恢复原色的问题
修复属性对话框传参可能失败的问题

Fixed paste (Ctrl+V / context menu) doing nothing due to IPC structured-clone failure on reactive objects
Fixed "invalid path" error on cut-paste caused by clipboard cut mode not being mapped to the move operation
Fixed cut highlighting not being restored after Ctrl+R or menu refresh
Fixed a potential parameter passing failure in the properties dialog

## [0.1.1] - 2026-11-11

### feat | 新功能 / Features

文件列表支持 doubleCommander 风格快速搜索：输入时底部弹出悬浮输入框，显示搜索内容和匹配计数；列表保持全量可见，上下键仅在匹配条目前缀范围内轮换；Enter / 双击 / Esc 均可关闭搜索框；支持退格修改、输入错误即时修正

File list now supports doubleCommander-style quick search: typing triggers a floating input bar at the bottom showing the query and match count; the full list remains visible while arrow keys navigate only among prefix-matched entries; Enter / double-click / Esc all close the search bar; backspace supports incremental correction

### build | 构建 / Build

更新 package.json 版本号至 0.1.1

Bump package.json version to 0.1.1

## [0.1.0] - 2026-11-10

### feat | 新功能 / Features

新增双面板文件浏览：左右面板独立、每侧最多 7 个标签、标签拖动排序、路径栏面包屑、位置下拉与驱动器/挂载点入口
新增高性能目录列表：两阶段加载、虚拟滚动、四列排序、多选模型与完整键盘导航，支持 10 万级条目目录
新增复制/移动任务队列：扫描、进度、速度、剩余时间、取消、冲突覆盖 / 跳过 / 重命名 / 全部应用、失败汇总，临时文件 + 原子重命名保证写入安全
新增新建文件夹、新建文件、重命名、删除到回收站与属性查看，包含平台文件名校验
新增内部剪贴板与系统文本路径互操作（含 `Ctrl+Shift+C` 复制绝对路径），支持面板间拖拽、拖出到系统文件管理器、从系统拖入
新增快速筛选、类型定位、右键菜单，以及 Enter / 双击调用系统默认程序打开文件（可执行文件二次确认、失败提示）
新增设置页（外观 / 字体 / 行为 / 列 / 会话 / 快捷键 / 关于）、`F1` 快捷键帮助、主题切换、界面缩放与字体调整
新增中英双语界面，默认跟随系统语言，可在「工具 → 语言」中切换

Add dual-pane browsing: independent panes, up to 7 tabs per pane, tab drag reordering, breadcrumb path bar, places menu and drives/mounts
Add a high-performance listing: two-phase loading, virtual scrolling, four sortable columns, multi-selection and full keyboard navigation for folders with 100k+ entries
Add a copy/move task queue: scanning, progress, speed, ETA, cancel, overwrite / skip / rename / apply-to-all conflict handling, failure summary, and temp-file + atomic rename for safe writes
Add new folder, new file, rename, move to trash and properties, including platform-specific name validation
Add internal clipboard with system path-text interop (`Ctrl+Shift+C` to copy absolute paths), drag between panes, drag out to the system file manager, and drag in from the system
Add quick filter, type-ahead, context menu, and open-with-system-default via Enter / double-click (with executable confirmation and clear failure messages)
Add a settings dialog (Appearance / Fonts / Behavior / Columns / Session / Shortcuts / About), `F1` shortcut help, theme switching, interface zoom and font controls
Add English and Simplified Chinese UI, following the system language by default and switchable via Tools → Language

### build | 构建 / Build

新增 GitHub Actions Release 工作流：推送 `v*` 标签时自动构建 `app.asar`、打包 CanBox zip 并发布到 GitHub Release

Add a GitHub Actions Release workflow: pushing a `v*` tag builds `app.asar`, packs the CanBox zip and publishes it to GitHub Releases

### docs | 文档 / Documentation

新增中英双语 README 与界面截图

Add a bilingual README with screenshots
