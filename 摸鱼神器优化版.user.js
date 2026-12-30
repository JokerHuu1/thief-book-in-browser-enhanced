// ==UserScript==
// @name                      摸鱼阅读器
// @namespace                 No Space
// @version                   5.1.0
// @description               浏览器隐蔽阅读神器，支持TXT与EPUB(纯文本)。F1唤醒/隐藏，具备编码自动识别、自动翻页(可调速)、语音朗读、章节目录、书签、书架(≤30MB全文缓存+MD5)、自动去首行缩进、文字底色、隐形模式等功能。
// @author                    JokerHuu
// @license                   MIT
// @match                     http*://*/*
// @grant                     GM_setValue
// @grant                     GM_getValue
// @grant                     GM_deleteValue
// @website                   https://greasyfork.org/zh-CN/scripts/613583
// ==/UserScript==

/*
 * 摸鱼神器优化版 —— 基于 GreasyFork 脚本 479230「摸鱼神器网页版(Thief book in browser)」
 * 修改与功能增强（增加隐蔽选项版本 561705，MIT 许可），原作者版权归原作者所有。
 * 来源：https://greasyfork.org/zh-CN/scripts/479230
 * 上游项目：https://github.com/chocovon/thiefbook-js
 * 许可：MIT（保留原作者版权声明）
 *
 * 本优化版新增：统一 F1 显隐、带标签的设置面板、文字底色、书架(全文缓存+MD5)、
 * 自动翻页(可调速)、语音朗读、章节目录、EPUB 纯文本、自动去首行缩进等。
 */

(function() {
    'use strict';

    (function() {
        let text = '点击阅读行区域打开设置，选择小说开始阅读';
        let lines = [];
        let lineWidthPx = parseInt(GM_getValue("thief-book-line-width-px", 600)); // 阅读行固定像素宽度
        if (isNaN(lineWidthPx) || lineWidthPx < 120) lineWidthPx = 600;
        let lineLength = 40; // 每行字数，由固定行宽 px 与字号自动推算（不允许单独设置）
        let maxLines = parseInt(GM_getValue("thief-book-max-lines", 1));
        if (![1, 2, 3].includes(maxLines)) maxLines = 1; // 最多三行阅读
        let pointer = 0;
        // 显示游标：printLine 从 displayOffset（cleanText 字符偏移）起切 maxLines 行，
        // 并把实际切完的终点记到 displayEnd。翻页按 displayEnd 推进，与 lines[] 解耦，
        // 彻底避免「首行扣进度前缀导致显示层比 lines[] 少字 → 翻页丢字」。
        let displayOffset = 0;
        let displayEnd = 0;
        let displayStack = []; // 回退历史（每次前进压入旧 displayOffset）
        let keyNextLine = 'Period';
        let keyPreLine = 'Comma';
        let keyHide = 'F1';
        let keyTimer = 'Enter';

        // --- 核心设置 ---
        let hide = true; // 默认隐藏
        let showMouseShortcuts = false; // 默认关闭悬浮窗
        // ---------------

        let progress = 0;
        let timer = null;
        let timerInterval = parseInt(GM_getValue("thief-book-timer-interval", 3000));
        let speakRateVal = parseFloat(GM_getValue("thief-book-speak-rate", 1.0));
        let speaking = false; // 语音朗读中
        let bookmode = false;
        let showLineProgress = GM_getValue("thief-book-show-line-progress", true); // 阅读行首是否显示进度前缀
        showLineProgress = (showLineProgress === undefined || showLineProgress === null) ? true : !!showLineProgress;
        const CODER_LIST = ['utf-8', 'gb18030', 'big5']; // 候选编码，需在使用它的初始化代码前定义
        let fileCoder = GM_getValue("thief-book-encoder", "utf-8");
        let currentFileBuffer = null; // 当前打开文件的原始字节，用于自动识别/切换编码
        let currentBookName = "";
        let allBookmarks = GM_getValue("thief-book-manual-bookmarks", {});
        let opacityVal = parseFloat(GM_getValue("thief-book-opacity", 0.9));
        let floatOpacityVal = parseFloat(GM_getValue("thief-book-float-opacity", 0.55)); // 悬浮窗透明度
        let customColor = GM_getValue("thief-book-custom-color", "#2b2b2b");
        let fontSizeVal = parseInt(GM_getValue("thief-book-font-size-val", 12));
        let customFont = GM_getValue("thief-book-font-family", 'Arial, "Microsoft YaHei", sans-serif');
        const LINE_PAD_LR = 10; // 阅读行容器左右内边距（px），上下各 6px（文本与外框的距离）
        // ---- Canvas 像素测量：按真实渲染宽度切行，杜绝末尾截断与右侧留白 ----
        let measureCtx = null, measureFontKey = '', charWCache = {};
        function ensureMeasureReady() {
            if (!measureCtx) {
                try { measureCtx = document.createElement('canvas').getContext('2d'); }
                catch(e) { measureCtx = null; }
            }
            if (measureCtx) {
                let key = fontSizeVal + '|' + customFont;
                if (key !== measureFontKey) {
                    measureCtx.font = fontSizeVal + 'px ' + customFont;
                    charWCache = {};
                    measureFontKey = key;
                }
            }
        }
        function charPixelWidth(ch) {
            if (!measureCtx) return fontSizeVal;
            let cw = charWCache[ch];
            if (cw === undefined) { cw = measureCtx.measureText(ch).width; charWCache[ch] = cw; }
            return cw;
        }
        function textPixelWidth(s) {
            ensureMeasureReady();
            if (!measureCtx) return s.length * fontSizeVal;
            let w = 0;
            for (let i = 0; i < s.length; i++) w += charPixelWidth(s[i]);
            return w;
        }
        // 容器内容区可用宽度（行宽 - 左右内边距），全局切行与显示均以此为满宽基准
        function contentAvailPx() {
            return Math.max(lineWidthPx - 2 * LINE_PAD_LR, fontSizeVal * 4);
        }
        // 兼容旧字段：lineLength 仅用于书架元数据与目录缓存键，切行以像素为准
        function recalcLineLength() {
            lineLength = Math.max(5, Math.floor(contentAvailPx() / fontSizeVal));
        }
        recalcLineLength();
        // 文字底色
        let textBgEnabled = !!GM_getValue("thief-book-textbg-enabled", true);
        let textBgColor = GM_getValue("thief-book-textbg-color", "#e6e6e6");
        // 阅读行位置（左下/右下/左上/右上），距边固定 2px
        let linePos = GM_getValue("thief-book-line-pos", "bl");
        if (!['bl','br','tl','tr'].includes(linePos)) linePos = 'bl';
        const lineMargin = 2;
        // 失焦自动暂停（切标签/窗口时暂停自动翻页与朗读）
        let pauseOnBlur = GM_getValue("thief-book-pause-on-blur", true);
        pauseOnBlur = (pauseOnBlur === undefined || pauseOnBlur === null) ? true : !!pauseOnBlur;
        // 正文智能清理（合并折断段落、跳过空行/乱码行）
        let smartClean = GM_getValue("thief-book-smart-clean", true);
        smartClean = (smartClean === undefined || smartClean === null) ? true : !!smartClean;
        // 书架：{ [bookName]: { md5, size, large, progress, coder, lineLength, lastRead } }
        // 全文单独存 GM 键 "thief-book-content#<书名>"，与进度元数据分离，避免翻页时反复写入大文本
        // 混合模式：≤30MB 存全文可秒开；>30MB 只存 MD5 指纹+进度，打开时选文件校验续读
        const FULL_TEXT_LIMIT = 30 * 1024 * 1024; // 30MB 全文缓存阈值
        const RAW_BUFFER_LIMIT = 15 * 1024 * 1024; // 原始字节缓存阈值（gzip 压缩后异步写盘，≤15MB 的书都能秒切编码不弹窗）
        let shelf = GM_getValue("thief-book-shelf", {});
        let pendingBookName = ""; // 从书架点击大书后，等待用户重选文件匹配
        let pendingForceCoder = ""; // 强制切换编码时，等待用户重选文件后按此编码解码
        let tocCache = null; // 目录解析缓存
        let lineStarts = []; // 每行在 cleanText 中的起始偏移
        let cleanText = "";  // 去掉 \r 的原始文本
        let epubToc = null;  // epub 自带目录 [{offset, title}]
        let cleanCache = { src: null, out: null }; // 全本智能清理结果缓存（同一 text 只清理一次）
        let cleanOffsetMap = []; // cleanRawText 构建的「原文偏移 -> 清理后偏移」映射，供 EPUB 目录定位
        // 章节标题 / 句末标点：区分「正常换行」与「段内硬换行」，并用于正文标题行加粗
        // 提前到变量区，避免初始化阶段 createLine 触发 const 暂时性死区
        const CUT_HEAD = /^\s*(第[零〇一二三四五六七八九十百千万两0-9]+[章节回卷集部篇]|序章|楔子|前言|引子|自序|序言|后记|尾声|终章|番外|附录|外传|Chapter|CHAPTER|Part|PART)/;
        const CUT_END_PUNCT = /[。！？!?…"'”’』」）】]$/;
        let reflowTimer = null; // 行宽拖动重排防抖

        // ---------- 样式 ----------
        var newStyle = document.createElement("style");
        newStyle.innerHTML = '' +
            ':root {' +
            '  --thief-book-font-size: ' + fontSizeVal + 'px;' +
            '  --thief-book-line-width-px: ' + lineWidthPx + 'px;' +
            '  --thief-book-font-color: ' + customColor + ';' +
            '  --thief-book-bg-color: ' + (textBgEnabled ? textBgColor : 'transparent') + ';' +
            '  --thief-book-font-family: ' + customFont + ';' +
            '  --thief-book-float-opacity: ' + floatOpacityVal + ';' +
            '}' +
            '.thief-book-line-box {' +
            '  position: fixed; left: 2px; bottom: 0px; z-index: 99998; pointer-events: none;' +
            '  width: var(--thief-book-line-width-px);' +
            '  max-width: calc(100vw - 14px);' +
            '  box-sizing: border-box;' +
            '  padding: 4px 10px;' + // 多行文本整体与背景框上下左右的内边距
            '  background-color: var(--thief-book-bg-color);' +
            '  border-radius: 6px;' +
            '}' +
            '.thief-book-line {' +
            '  font-size: var(--thief-book-font-size);' +
            '  color: var(--thief-book-font-color);' +
            '  font-family: var(--thief-book-font-family);' +
            '  text-align: left;' +
            '  height: 20px; line-height: 20px;' + // 行距不变，行间紧贴
            '  white-space: pre;' +
            '  overflow: hidden;' +
            '  transition: opacity 0.2s;' +
            '}' +
            '.thief-book-line.tb-chap-line { font-weight: 700; }' + // 正文章节标题加粗
            '.thief-book-mouse-area {' +
            '  position: fixed; left: 0; bottom: 0; z-index: 99999; height: 40px;' +
            '  width: max(380px, var(--thief-book-line-width-px));' + // 覆盖整个阅读行区域，任意位置点击/悬停均可唤出面板
            '  max-width: calc(100vw - 4px);' +
            '}' +
            '.thief-book-settings-area.tb-settings-open {' +
            '  opacity: 1 !important; pointer-events: auto !important;' +
            '}' +
            '.thief-book-settings-area {' +
            '  position: fixed; left: 10px; bottom: 30px;' +
            '  max-height: calc(100vh - 80px); overflow-y: auto;' +
            '  width: 380px; box-sizing: border-box;' +
            '  transition: 0.25s;' +
            '  background: rgba(252,252,253,0.98);' +
            '  padding: 8px 12px 10px;' +
            '  border-radius: 10px;' +
            '  box-shadow: 0 6px 24px rgba(0,0,0,0.16), 0 1px 3px rgba(0,0,0,0.08);' +
            '  opacity: 0; pointer-events: none;' +
            '  border: 1px solid #e2e5ea;' +
            '  font-family: -apple-system, "Microsoft YaHei", Arial, sans-serif;' +
            '  font-size: 13px; color: #333;' +
            '  user-select: none;' +
            '}' +
            '.tb-header {' +
            '  display: flex; align-items: center; justify-content: space-between;' +
            '  padding-bottom: 7px; margin-bottom: 6px; border-bottom: 1px solid #edf0f3;' +
            '}' +
            '.tb-title { font-size: 15px; font-weight: 700; color: #1f2937; letter-spacing: 0.3px; }' +
            '.tb-bookname-bar {' +
            '  display: flex; flex-direction: column; gap: 4px;' +
            '  font-size: 12px; font-weight: 600; color: #2b6cb0; background: linear-gradient(90deg,#eaf3ff,#f4f8ff);' +
            '  border-left: 3px solid #409eff; border-radius: 4px; padding: 6px 8px; margin-bottom: 7px;' +
            '  white-space: nowrap;' +
            '}' +
            '.tb-bar-line { display: flex; align-items: center; gap: 6px; }' +
            '.tb-bar-chapline { padding-top: 3px; border-top: 1px solid #dbeafe; }' +
            '.tb-bar-book { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }' +
            '.tb-bar-chap { flex: 1 1 auto; min-width: 0; font-weight: 700; font-size: 11px; color: #475569;' +
            '  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }' +
            '.tb-bar-chap:hover { color: #1677d2; }' +
            '.tb-bar-meta { flex: 0 0 auto; font-weight: 400; font-variant-numeric: tabular-nums; color: #334155; }' +
            '.tb-bar-actions { flex: 0 0 auto; display: inline-flex; gap: 3px; }' +
            '.tb-bar-btn { padding: 1px 6px; font-size: 11px; border: 1px solid #cfe3fb; border-radius: 4px;' +
            '  background: #fff; color: #1677d2; cursor: pointer; white-space: nowrap; transition: 0.15s; }' +
            '.tb-bar-btn:hover { background: #409eff; border-color: #409eff; color: #fff; }' +
            '.tb-bar-btn:disabled { opacity: 0.45; cursor: default; background: #f1f5f9; color: #94a3b8; border-color: #e2e8f0; }' +
            '.tb-header-right { display: flex; align-items: center; gap: 6px; }' +
            '.tb-coder-select {' +
            '  font-size: 11px; font-weight: 600; color: #4b5563; background: #eef1f5;' +
            '  border: 1px solid #dfe4eb; border-radius: 10px; padding: 3px 6px; cursor: pointer; outline: none;' +
            '}' +
            '.tb-coder-select:hover { border-color: #409eff; color: #1677d2; }' +
            '.tb-coder-select:disabled { opacity: 0.65; cursor: default; }' +
            '.tb-row {' +
            '  display: flex; align-items: center; gap: 9px;' +
            '  min-height: 30px; padding: 2px 0;' +
            '}' +
            '.tb-label {' +
            '  width: 68px; flex: 0 0 68px; font-size: 12px; color: #6b7280; text-align: right;' +
            '}' +
            '#thief-book-div .tb-main-body { position: relative !important; }' +
            '.tb-progress-info { flex: 1; font-size: 12px; color: #555; font-variant-numeric: tabular-nums; }' +
            '.tb-line-count { display: flex; gap: 5px; flex: 1; }' +
            '.tb-lc-btn {' +
            '  flex: 1; text-align: center; padding: 5px 0; font-size: 12px;' +
            '  border: 1px solid #dfe4eb; border-radius: 5px; background: #fff; cursor: pointer; transition: 0.15s;' +
            '}' +
            '.tb-lc-btn:hover { background: #f0f6ff; border-color: #409eff; }' +
            '.tb-lc-btn.active { background: #409eff; border-color: #409eff; color: #fff; font-weight: 600; }' +
            '.tb-switch-desc { font-size: 11px; color: #94a3b8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }' +
            '.tb-jump-total { font-size: 11px; color: #888; text-align: right; margin-top: 2px; }' +
            '.tb-val {' +
            '  min-width: 40px; text-align: right; font-size: 12px; color: #374151; font-weight: 600;' +
            '  font-variant-numeric: tabular-nums;' +
            '}' +
            '#thief-book-div .tb-slider {' +
            '  flex: 1; -webkit-appearance: none; appearance: none;' +
            '  height: 14px; background: transparent; cursor: pointer; margin: 0; padding: 0; border: none;' +
            '}' +
            '#thief-book-div .tb-slider::-webkit-slider-runnable-track {' +
            '  height: 3px; border-radius: 2px;' +
            '  background: linear-gradient(to right, #409eff var(--pct, 0%), #e2e8f0 var(--pct, 0%));' +
            '}' +
            '#thief-book-div .tb-slider::-webkit-slider-thumb {' +
            '  -webkit-appearance: none; width: 12px; height: 12px; border-radius: 50%;' +
            '  background: #409eff; border: 2px solid #fff; box-shadow: 0 1px 3px rgba(46,142,240,0.45);' +
            '  margin-top: -4.5px; transition: transform 0.12s, box-shadow 0.12s;' +
            '}' +
            '#thief-book-div .tb-slider::-webkit-slider-thumb:hover { transform: scale(1.18); box-shadow: 0 1px 5px rgba(46,142,240,0.6); }' +
            '#thief-book-div .tb-slider::-moz-range-track {' +
            '  height: 3px; border-radius: 2px;' +
            '  background: linear-gradient(to right, #409eff var(--pct, 0%), #e2e8f0 var(--pct, 0%));' +
            '}' +
            '#thief-book-div .tb-slider::-moz-range-thumb {' +
            '  width: 12px; height: 12px; border-radius: 50%;' +
            '  background: #409eff; border: 2px solid #fff; box-shadow: 0 1px 3px rgba(46,142,240,0.45);' +
            '}' +
            '.tb-select {' +
            '  flex: 1; height: 28px; font-size: 12px; border: 1px solid #e0e4ea;' +
            '  border-radius: 5px; background: #fff; color: #333; padding: 0 6px; cursor: pointer;' +
            '}' +
            '.tb-color {' +
            '  width: 30px; height: 25px; border: 1px solid #d5dae2; border-radius: 5px;' +
            '  padding: 0; cursor: pointer; background: none; flex: 0 0 auto;' +
            '}' +
            '.tb-switch { position: relative; width: 40px; height: 22px; flex: 0 0 40px; cursor: pointer; }' +
            '.tb-switch input { opacity: 0; width: 0; height: 0; }' +
            '.tb-switch-track {' +
            '  position: absolute; inset: 0; background: #ccc; border-radius: 22px; transition: 0.2s;' +
            '}' +
            '.tb-switch-track:before {' +
            '  content: ""; position: absolute; width: 18px; height: 18px; left: 2px; top: 2px;' +
            '  background: #fff; border-radius: 50%; transition: 0.2s; box-shadow: 0 1px 2px rgba(0,0,0,0.2);' +
            '}' +
            '.tb-switch input:checked + .tb-switch-track { background: #409eff; }' +
            '.tb-switch input:checked + .tb-switch-track:before { transform: translateX(18px); }' +
            '.tb-btn {' +
            '  display: inline-flex; align-items: center; justify-content: center; gap: 5px;' +
            '  padding: 5px 12px; font-size: 12px; border: 1px solid #dfe4eb; border-radius: 6px;' +
            '  background: #fff; cursor: pointer; color: #374151; transition: 0.15s;' +
            '}' +
            '.tb-btn:hover { background: #f0f6ff; border-color: #409eff; color: #1677d2; }' +
            '.tb-btn-primary { background: linear-gradient(180deg,#4ba3ff,#2e8ef0); border-color: #2e8ef0; color: #fff; box-shadow: 0 1px 3px rgba(46,142,240,0.3); }' +
            '.tb-btn-primary:hover { background: linear-gradient(180deg,#3d96fa,#1f7fe0); color: #fff; }' +
            '.tb-section-title {' +
            '  font-size: 11px; font-weight: 600; color: #94a3b8; margin: 7px 0 3px; padding-bottom: 2px;' +
            '  border-bottom: 1px solid #eef1f5; letter-spacing: 0.8px;' +
            '}' +
            '.tb-tools { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; padding-top: 4px; }' +
            '.tb-tool {' +
            '  padding: 7px 2px; font-size: 11px; border: 1px solid #e5e9ef; border-radius: 6px;' +
            '  background: #fff; cursor: pointer; white-space: nowrap;' +
            '  text-align: center; box-sizing: border-box; transition: 0.15s;' +
            '}' +
            '.tb-tool:hover { background: #f0f6ff; border-color: #409eff; color: #1677d2; }' +
            '.tb-tool.active { background: #409eff; border-color: #409eff; color: #fff; }' +
            '.tb-hint { margin-top: 7px; font-size: 11px; color: #94a3b8; line-height: 1.4; text-align: center; }' +
            '#thief-book-div .thief-book-panel {' +
            '  display: none; position: fixed !important; left: 10px !important; bottom: 30px !important;' +
            '  width: 300px !important; max-height: 360px !important; overflow-y: auto !important;' +
            '  background: #fff !important; border: 1px solid #ccc !important; border-radius: 6px !important;' +
            '  box-shadow: 0 4px 16px rgba(0,0,0,0.2) !important; font-size: 12px !important;' +
            '  z-index: 2147483646 !important; pointer-events: auto !important;' +
            '  font-family: -apple-system, "Microsoft YaHei", Arial, sans-serif !important;' +
            '  box-sizing: border-box !important; margin: 0 !important; padding: 0 !important;' +
            '  color: #333 !important;' +
            '}' +
            '#thief-book-div .tb-panel-title {' +
            '  position: sticky !important; top: 0 !important; padding: 7px 10px !important;' +
            '  background: #f5f5f5 !important; font-weight: 600 !important;' +
            '  border-bottom: 1px solid #e5e5e5 !important; display: flex !important;' +
            '  justify-content: space-between !important; align-items: center !important;' +
            '  z-index: 1 !important;' +
            '}' +
            '#thief-book-div .tb-panel-close {' +
            '  cursor: pointer !important; color: #888 !important; font-weight: normal !important;' +
            '  padding: 2px 6px !important; margin: -2px -6px -2px 0 !important;' +
            '  font-size: 16px !important; line-height: 20px !important; pointer-events: auto !important;' +
            '  user-select: none !important;' +
            '}' +
            '#thief-book-div .tb-panel-close:hover { color: #e33 !important; }' +
            '#thief-book-div .tb-item {' +
            '  padding: 9px 12px !important; border-bottom: 1px solid #f0f0f0 !important;' +
            '  cursor: pointer !important; display: flex !important;' +
            '  justify-content: space-between !important; align-items: center !important; gap: 6px !important;' +
            '}' +
            '#thief-book-div .tb-item:hover { background: #f5f9ff !important; }' +
            '#thief-book-div .tb-item-main { min-width: 0 !important; flex: 1 !important; }' +
            '#thief-book-div .tb-item-name {' +
            '  font-size: 12px !important; font-weight: 500 !important; color: #222 !important; overflow: hidden !important;' +
            '  text-overflow: ellipsis !important; white-space: nowrap !important;' +
            '}' +
            '#thief-book-div .tb-item-sub { font-size: 11px !important; color: #999 !important; margin-top: 3px !important; }' +
            '#thief-book-div .tb-item-del {' +
            '  color: #ccc !important; font-size: 14px !important; padding: 0 3px !important;' +
            '  flex: 0 0 auto !important; cursor: pointer !important;' +
            '}' +
            '#thief-book-div .tb-item-del:hover { color: #e33 !important; }' +
            '#thief-book-div .tb-shelf-item { align-items: flex-start !important; gap: 8px !important; padding: 8px 10px !important; }' +
            '#thief-book-div .tb-cover {' +
            '  width: 42px !important; height: 59px !important; flex: 0 0 42px !important;' +
            '  object-fit: cover !important; border-radius: 3px !important;' +
            '  border: 1px solid rgba(0,0,0,0.08) !important; background: #eee !important;' +
            '}' +
            '#thief-book-div .tb-empty { padding: 16px 10px !important; color: #999 !important; text-align: center !important; line-height: 1.6 !important; }' +
            // 二级页面：覆盖在设置面板内部的子视图
            '#thief-book-div .tb-subpanel {' +
            '  display: none; position: absolute !important; left: 0 !important; top: 0 !important;' +
            '  width: 100% !important; height: 100% !important; max-height: none !important;' +
            '  background: rgba(250,250,250,0.99) !important; z-index: 5 !important;' +
            '  overflow-y: auto !important; box-sizing: border-box !important; border-radius: 0 0 8px 8px !important;' +
            '}' +
            '#thief-book-div .tb-subpanel.tb-sub-open { display: block !important; }' +
            '#thief-book-div .tb-subbar {' +
            '  position: sticky !important; top: 0 !important; z-index: 2 !important;' +
            '  display: flex !important; align-items: center !important; gap: 8px !important;' +
            '  padding: 7px 10px !important; background: #f8fafc !important;' +
            '  border-bottom: 1px solid #e9edf2 !important; font-weight: 700 !important; color: #1f2937 !important;' +
            '}' +
            '#thief-book-div .tb-sub-back {' +
            '  cursor: pointer !important; padding: 3px 10px !important; border: 1px solid #dfe4eb !important;' +
            '  border-radius: 5px !important; background: #fff !important; font-size: 12px !important; color: #374151 !important;' +
            '}' +
            '#thief-book-div .tb-sub-back:hover { border-color: #409eff !important; color: #1677d2 !important; background: #f0f6ff !important; }' +
            // 细滚动条，避免占用面板宽度
            '.thief-book-settings-area::-webkit-scrollbar, .tb-subpanel::-webkit-scrollbar { width: 5px; }' +
            '.thief-book-settings-area::-webkit-scrollbar-thumb, .tb-subpanel::-webkit-scrollbar-thumb { background: #d3dae3; border-radius: 3px; }' +
            '.thief-book-settings-area::-webkit-scrollbar-track, .tb-subpanel::-webkit-scrollbar-track { background: transparent; }' +
            '.tb-chapbar { display: flex; align-items: center; gap: 6px; margin: 3px 0 6px; }' +
            '.tb-chap-btn { padding: 5px 10px; font-size: 12px; border: 1px solid #dfe4eb; border-radius: 5px; background:#fff; cursor:pointer; flex:0 0 auto; transition:0.15s; }' +
            '.tb-chap-btn:hover { background:#eef5ff; border-color:#409eff; color:#1677d2; }' +
            '.tb-chap-name { flex:1; min-width:0; font-size: 12px; font-weight:600; color:#374151; text-align:center; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }' +
            '.tb-jump-row { display:flex; align-items:center; gap:7px; margin-top:2px; }' +
            '.tb-seg { display:inline-flex; flex:0 0 auto; background:#f1f5f9; border:1px solid #e5eaf0; border-radius:6px; padding:2px; gap:2px; }' +
            '.tb-seg-btn { padding:3px 9px; font-size: 11px; color:#64748b; border-radius:4px; cursor:pointer; white-space:nowrap; transition:0.15s; }' +
            '.tb-seg-btn:hover { color:#1677d2; }' +
            '.tb-seg-btn.active { background:#409eff; color:#fff; font-weight:600; box-shadow:0 1px 3px rgba(46,142,240,0.35); }' +
            '.tb-jump-input { width:56px; height:26px; border:1px solid #dfe4eb; border-radius:5px; padding:0 6px; font-size: 12px; box-sizing:border-box; }' +
            '.tb-jump-unit { font-size: 11px; color:#888; }' +
            '.tb-jump-confirm { padding:5px 12px; font-size: 12px; border:1px solid #2e8ef0; border-radius:5px; background:linear-gradient(180deg,#4ba3ff,#2e8ef0); color:#fff; cursor:pointer; box-shadow:0 1px 3px rgba(46,142,240,0.3); }' +
            '.tb-jump-confirm:hover { background:#1f7fe0; }' +
            '#thief-book-div .tb-toc-search { display:flex; align-items:center; gap:6px; padding:6px 8px; position:sticky; top:38px; z-index:3; background:#f8fafc; border-bottom:1px solid #e9edf2; }' +
            '#thief-book-div .tb-toc-search input { flex:1; height:28px; border:1px solid #dfe4eb; border-radius:5px; padding:0 8px; font-size: 12px; box-sizing:border-box; outline:none; }' +
            '#thief-book-div .tb-toc-search input:focus { border-color:#409eff; }' +
            '#thief-book-div .tb-toc-search .tb-toc-locate { font-size: 11px; color:#1677d2; background:#eaf3ff; border:1px solid #cfe3fb; border-radius:5px; padding:3px 7px; cursor:pointer; white-space:nowrap; flex:0 0 auto; }' +
            '#thief-book-div .tb-toc-search .tb-toc-locate:hover { background:#d8eaff; }' +
            '#thief-book-div .tb-toc-search .tb-toc-count { font-size: 11px; color:#94a3b8; white-space:nowrap; }' +
            '#thief-book-div .tb-toc-vol { display:flex; align-items:center; gap:5px; padding:7px 10px; background:#f1f5f9; font-weight:700; font-size: 12px; color:#334155; cursor:pointer; border-bottom:1px solid #e6ebf1; }' +
            '#thief-book-div .tb-toc-vol .tb-vol-arrow { font-size:10px; color:#94a3b8; transition:transform 0.15s; }' +
            '#thief-book-div .tb-toc-vol.collapsed .tb-vol-arrow { transform:rotate(-90deg); }' +
            '#thief-book-div .tb-toc-item.cur { background:#e6f2ff !important; color:#1677d2; font-weight:600; border-left:3px solid #409eff; }' +
            '#thief-book-div .tb-toc-hidden { display:none !important; }' +
            '.tb-toast { position:fixed; left:50%; bottom:64px; transform:translateX(-50%) translateY(8px);' +
            '  background:rgba(30,41,59,0.92); color:#fff; font-size:12px; padding:7px 14px; border-radius:20px;' +
            '  box-shadow:0 4px 14px rgba(0,0,0,0.2); z-index:2147483647; opacity:0; pointer-events:none;' +
            '  transition:opacity 0.2s, transform 0.2s; white-space:nowrap; max-width:90vw; overflow:hidden; text-overflow:ellipsis;' +
            '  font-family:-apple-system,"Microsoft YaHei",Arial,sans-serif; }' +
            '.tb-toast.tb-toast-show { opacity:1; transform:translateX(-50%) translateY(0); }' +
            '.tb-help-line { padding:7px 2px; font-size: 12px; color:#444; line-height:1.7; border-bottom:1px dashed #e8e8e8; }' +
            '.tb-help-k { display:inline-block; padding:1px 6px; background:#eef2f7; border:1px solid #d8dee8; border-radius:3px; font-size: 11px; color:#333; }' +
            '#thief-book-searchbox {' +
            '  border: 1px solid #888; display: none; width: 320px; height: 130px;' +
            '  position: fixed; margin: auto; top: 0; left: 0; bottom: 0; right: 0;' +
            '  background-color: #fff; font-size: 13px; z-index: 100001;' +
            '  box-shadow: 0 0 12px rgba(0,0,0,0.25); border-radius: 6px;' +
            '  font-family: -apple-system, "Microsoft YaHei", Arial, sans-serif;' +
            '}' +
            '#thief-book-searchbox-title {' +
            '  width: 100%; height: 28px; line-height: 28px; background-color: #f5f5f5;' +
            '  color: #333; text-align: center; font-weight: bold;' +
            '  border-bottom: 1px solid #e5e5e5; border-radius: 6px 6px 0 0;' +
            '}' +
            '.thief-book-search-lines { margin: 10px; display: flex; gap: 6px; }' +
            '.thief-book-search-buttons {' +
            '  flex: 1; border: 1px solid #ccc; height: 24px; line-height: 24px;' +
            '  background-color: #f9f9f9; text-align: center; font-size: 12px;' +
            '  cursor: pointer; border-radius: 4px;' +
            '}' +
            '.thief-book-search-buttons:hover { background: #eef5ff; border-color: #409eff; }' +
            '#thief-book-div #thief-book-mouseShortcuts {' +
            '  position: fixed; top: 500px; left: 10px;' +
            '  height: 32px !important; width: 136px !important;' +
            '  display: flex; flex-direction: row !important; flex-wrap: nowrap !important;' +
            '  align-items: stretch !important;' +
            '  box-sizing: border-box !important;' +
            '  z-index: 99999 !important;' +
            '  background: rgba(38,42,50,var(--thief-book-float-opacity)) !important;' +
            '  box-shadow: 0 2px 10px rgba(0,0,0,0.28) !important;' +
            '  border-radius: 7px !important; overflow: hidden !important;' +
            '  font-size: 0 !important; line-height: 0 !important; margin: 0 !important; padding: 0 !important;' +
            '}' +
            '#thief-book-div .thief-book-floatIcon {' +
            '  box-sizing: border-box !important;' +
            '  flex: 1 1 0 !important; width: auto !important; height: 100% !important;' +
            '  display: flex !important; align-items: center !important; justify-content: center !important;' +
            '  margin: 0 !important; padding: 0 !important;' +
            '  border: none !important; border-right: 1px solid rgba(255,255,255,0.12) !important;' +
            '  background: transparent !important;' +
            '  cursor: pointer !important;' +
            '  color: #fff !important; font-size: 0 !important; line-height: 0 !important;' +
            '}' +
            '#thief-book-div .thief-book-floatIcon:last-child { border-right: none !important; }' +
            '#thief-book-div .thief-book-floatIcon:hover { background: rgba(255,255,255,0.16) !important; }' +
            '#thief-book-div .thief-book-floatIcon:active { background: rgba(64,158,255,0.45) !important; }' +
            '#thief-book-div .thief-book-floatIcon svg {' +
            '  width: 17px !important; height: 17px !important; display: block !important;' +
            '  fill: none !important; stroke: #fff !important; stroke-width: 2 !important;' +
            '  stroke-linecap: round !important; stroke-linejoin: round !important;' +
            '}';
        document.head.appendChild(newStyle);

        // ---------- 界面 ----------
        var newDiv = document.createElement("div");
        newDiv.id = "thief-book-div";
        newDiv.innerHTML =
            '<div id="thief-book-leftCorner" class="thief-book-mouse-area">\n' +
            '  <div id="thief-book-settings" class="thief-book-settings-area">\n' +
            '    <div class="tb-header">\n' +
            '      <span class="tb-title">📖 摸鱼阅读器</span>\n' +
            '      <span class="tb-header-right">\n' +
            '        <select id="thief-book-coderSelect" class="tb-coder-select" title="选择文本编码">' +
            '          <option value="utf-8">utf-8</option><option value="gb18030">gb18030</option><option value="big5">big5</option>' +
            '        </select>\n' +
            '      </span>\n' +
            '    </div>\n' +
            '    <div id="thief-book-bookname-bar" class="tb-bookname-bar" style="display:none">' +
            '      <div class="tb-bar-line">' +
            '        <span id="thief-book-barBook" class="tb-bar-book"></span>' +
            '        <span id="thief-book-barMeta" class="tb-bar-meta"></span>' +
            '      </div>' +
            '      <div class="tb-bar-line tb-bar-chapline">' +
            '        <span id="thief-book-barChap" class="tb-bar-chap" title="点击打开目录"></span>' +
            '        <span class="tb-bar-actions">' +
            '          <span id="thief-book-barPrevChap" class="tb-bar-btn" title="上一章">◀ 上一章</span>' +
            '          <span id="thief-book-barNextChap" class="tb-bar-btn" title="下一章">下一章 ▶</span>' +
            '        </span>' +
            '      </div>' +
            '    </div>\n' +
            '    <div class="tb-main-body">\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">打开小说</span>\n' +
            '      <label class="tb-btn tb-btn-primary" title="打开 .txt / .epub 小说并自动加入书架">📂 选择文件\n' +
            '        <input type="file" id="thief-book-selectFile" accept=".txt,.epub" style="display:none">\n' +
            '      </label>\n' +
            '      <span id="thief-book-shelfBtn" class="tb-btn" title="打开书架">📚 书架 (<span id="thief-book-shelfCount">0</span>)</span>\n' +
            '    </div>\n' +
            '    <div class="tb-section-title">阅读</div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">阅读进度</span>\n' +
            '      <span id="thief-book-progressText" class="tb-progress-info">--</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">行首进度</span>\n' +
            '      <label class="tb-switch" title="在阅读行首显示百分比进度">\n' +
            '        <input type="checkbox" id="thief-book-lineProgressToggle"' + (showLineProgress ? ' checked' : '') + '>\n' +
            '        <span class="tb-switch-track"></span>\n' +
            '      </label>\n' +
            '      <span class="tb-switch-desc">阅读行首显示百分比</span>\n' +
            '    </div>\n' +
            '    <div class="tb-jump-row">\n' +
            '      <span class="tb-label">跳转到</span>\n' +
            '      <input id="thief-book-jumpInput" class="tb-jump-input" type="number" min="0" placeholder="数值">\n' +
            '      <span id="thief-book-jumpUnit" class="tb-jump-unit">%</span>\n' +
            '      <span id="thief-book-jumpSeg" class="tb-seg">\n' +
            '        <span class="tb-seg-btn active" data-mode="pct" title="按阅读进度百分比跳转">百分比</span>\n' +
            '        <span class="tb-seg-btn" data-mode="chap" title="按章节序号跳转">章节</span>\n' +
            '      </span>\n' +
            '      <span id="thief-book-jumpConfirm" class="tb-jump-confirm">跳转</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">行宽</span>\n' +
            '      <input id="thief-book-lineWidthSlider" class="tb-slider" type="range" min="120" max="1600" step="20" value="' + lineWidthPx + '">\n' +
            '      <span id="thief-book-lineWidthText" class="tb-val">' + lineWidthPx + 'px</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">显示行数</span>\n' +
            '      <div id="thief-book-lineCount" class="tb-line-count">\n' +
            '        <span class="tb-lc-btn" data-lines="1">1 行</span>\n' +
            '        <span class="tb-lc-btn" data-lines="2">2 行</span>\n' +
            '        <span class="tb-lc-btn" data-lines="3">3 行</span>\n' +
            '      </div>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">阅读位置</span>\n' +
            '      <div id="thief-book-linePosSeg" class="tb-line-count">\n' +
            '        <span class="tb-lc-btn' + (linePos==='bl'?' active':'') + '" data-pos="bl" title="左下角">左下</span>\n' +
            '        <span class="tb-lc-btn' + (linePos==='br'?' active':'') + '" data-pos="br" title="右下角">右下</span>\n' +
            '        <span class="tb-lc-btn' + (linePos==='tl'?' active':'') + '" data-pos="tl" title="左上角">左上</span>\n' +
            '        <span class="tb-lc-btn' + (linePos==='tr'?' active':'') + '" data-pos="tr" title="右上角">右上</span>\n' +
            '      </div>\n' +
            '    </div>\n' +
            '    <div class="tb-section-title">外观</div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">文字颜色</span>\n' +
            '      <input type="color" id="thief-book-colorPicker" class="tb-color" value="' + customColor + '">\n' +
            '      <span id="thief-book-colorText" class="tb-val">' + customColor + '</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">字号</span>\n' +
            '      <span id="thief-book-decreaseFontsize" class="tb-btn" title="缩小字号">A-</span>\n' +
            '      <span id="thief-book-fontSizeText" class="tb-val">' + fontSizeVal + '</span>\n' +
            '      <span id="thief-book-increaseFontsize" class="tb-btn" title="放大字号">A+</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">文字底色</span>\n' +
            '      <label class="tb-switch" title="为文字加背景底色，方便阅读">\n' +
            '        <input type="checkbox" id="thief-book-bgToggle"' + (textBgEnabled ? ' checked' : '') + '>\n' +
            '        <span class="tb-switch-track"></span>\n' +
            '      </label>\n' +
            '      <input type="color" id="thief-book-bgColorPicker" class="tb-color" value="' + textBgColor + '">\n' +
            '      <span id="thief-book-bgColorText" class="tb-val">' + textBgColor + '</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">透明度</span>\n' +
            '      <input id="thief-book-opacitySlider" class="tb-slider" type="range" min="0.05" max="1" step="0.05" value="' + opacityVal + '">\n' +
            '      <span id="thief-book-opacityText" class="tb-val">' + Math.round(opacityVal * 100) + '%</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">悬浮窗</span>\n' +
            '      <input id="thief-book-floatOpacitySlider" class="tb-slider" type="range" min="0.05" max="1" step="0.05" value="' + floatOpacityVal + '">\n' +
            '      <span id="thief-book-floatOpacityText" class="tb-val">' + Math.round(floatOpacityVal * 100) + '%</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">阅读字体</span>\n' +
            '      <select id="thief-book-fontSelect" class="tb-select"></select>\n' +
            '    </div>\n' +
            '    <div class="tb-row" id="thief-book-customFontRow" style="display:none">\n' +
            '      <span class="tb-label">字体名</span>\n' +
            '      <input type="text" id="thief-book-customFontInput" class="tb-select" placeholder="输入系统已安装字体名">\n' +
            '    </div>\n' +
            '    <div class="tb-section-title">工具</div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">翻页速度</span>\n' +
            '      <input id="thief-book-timerIntervalSlider" class="tb-slider" type="range" min="300" max="10000" step="100" value="' + timerInterval + '">\n' +
            '      <span id="thief-book-timerIntervalText" class="tb-val">' + (timerInterval / 1000).toFixed(1) + 's</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">失焦暂停</span>\n' +
            '      <label class="tb-switch" title="切到其他标签页或窗口时自动暂停翻页与朗读">\n' +
            '        <input type="checkbox" id="thief-book-pauseBlurToggle"' + (pauseOnBlur ? ' checked' : '') + '>\n' +
            '        <span class="tb-switch-track"></span>\n' +
            '      </label>\n' +
            '      <span class="tb-switch-desc">切后台自动暂停</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">文本优化</span>\n' +
            '      <label class="tb-switch" title="合并折断段落、跳过空行与乱码行、规范引号与冒号">\n' +
            '        <input type="checkbox" id="thief-book-smartCleanToggle"' + (smartClean ? ' checked' : '') + '>\n' +
            '        <span class="tb-switch-track"></span>\n' +
            '      </label>\n' +
            '      <span class="tb-switch-desc">合并断行 · 规范引号/冒号</span>\n' +
            '    </div>\n' +
            '    <div class="tb-tools">\n' +
            '      <span id="thief-book-timer" class="tb-tool" title="自动翻页 (Enter)">⏱️ 自动翻页</span>\n' +
            '      <span id="thief-book-toc" class="tb-tool" title="章节目录">📑 目录</span>\n' +
            '      <span id="thief-book-search" class="tb-tool" title="查找文字">🔍 查找</span>\n' +
            '      <span id="thief-book-bookmark" class="tb-tool" title="左键查看书签，右键添加">🔖 书签</span>\n' +
            '      <span id="thief-book-showMouseShortcuts" class="tb-tool" title="开关悬浮快捷键小窗">🎮 悬浮窗</span>\n' +
            '      <span id="thief-book-speak" class="tb-tool" title="语音朗读">🔊 朗读</span>\n' +
            '      <span id="thief-book-help" class="tb-tool" title="使用说明与快捷键">📖 使用说明</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row" id="thief-book-speakRateRow" style="display:none">\n' +
            '      <span class="tb-label">朗读语速</span>\n' +
            '      <input id="thief-book-speakRateSlider" class="tb-slider" type="range" min="0.5" max="2" step="0.1" value="' + speakRateVal + '">\n' +
            '      <span id="thief-book-speakRateText" class="tb-val">' + speakRateVal.toFixed(1) + 'x</span>\n' +
            '    </div>\n' +
            '    <div class="tb-hint">F1 显隐 · 悬浮1.2秒或点击阅读行区域打开设置</div>\n' +
            '    <div id="thief-book-subpanel" class="tb-subpanel">\n' +
            '      <div class="tb-subbar"><span id="thief-book-subback" class="tb-sub-back">‹ 返回</span><span id="thief-book-subtitle"></span></div>\n' +
            '      <div id="thief-book-subbody"></div>\n' +
            '    </div>\n' +
            '    </div>\n' +
            '  </div>\n' +
            '  <div id="thief-book-lineBox" class="thief-book-line-box"></div>\n' +
            '</div>\n' +
            '<div id="thief-book-toast" class="tb-toast"></div>\n' +
            '<div id="thief-book-searchbox">\n' +
            '   <div id="thief-book-searchbox-title">查找内容</div>\n' +
            '   <div class="thief-book-search-lines">\n' +
            '       <input type="text" id="thief-book-search-text" style="flex:1;height:24px;border:1px solid #ccc;border-radius:4px;padding:0 6px;">\n' +
            '   </div>\n' +
            '   <div class="thief-book-search-lines">\n' +
            '       <div id="thief-book-search-prev" class="thief-book-search-buttons">上一个</div>\n' +
            '       <div id="thief-book-search-next" class="thief-book-search-buttons">下一个</div>\n' +
            '       <div id="thief-book-search-close" class="thief-book-search-buttons">关闭</div>\n' +
            '   </div>\n' +
            '</div>' +
            '<div id="thief-book-mouseShortcuts">\n' +
            '    <div id="thief-book-onoffDiv" class="thief-book-floatIcon" title="显隐 (F1)"><svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg></div>\n' +
            '    <div id="thief-book-prelineDiv" class="thief-book-floatIcon" title="上一行 (,)"><svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg></div>\n' +
            '    <div id="thief-book-nextlineDiv" class="thief-book-floatIcon" title="下一行 (.)"><svg viewBox="0 0 24 24"><path d="M9 18l6-6-6-6"/></svg></div>\n' +
            '    <div id="thief-book-timerOnoffDiv" class="thief-book-floatIcon" title="自动翻页 (Enter)"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></div>\n' +
            '</div>';
        document.body.appendChild(newDiv);

        // ---------- 初始化 ----------
        function $(id) { return document.getElementById(id); }
        function hidePanel(panel) { panel.style.setProperty('display', 'none', 'important'); }
        function showPanel(panel) { panel.style.setProperty('display', 'block', 'important'); }
        function isPanelOpen(panel) { return panel.getAttribute('data-open') === '1'; }
        function setPanelOpen(panel, open) {
            if (open) { showPanel(panel); panel.setAttribute('data-open', '1'); }
            else { hidePanel(panel); panel.setAttribute('data-open', '0'); }
        }
        // 二级页面：书架/书签/目录/使用说明都在设置面板内部展示
        const SUB_TITLES = { shelf: '📚 我的书架', bookmark: '🔖 书签列表', toc: '📑 章节目录', help: '📖 使用说明' };
        let currentSubpage = '';
        function openSubpage(type) {
            if (currentSubpage === type) { closeSubpage(); return; }
            currentSubpage = type;
            $('thief-book-subtitle').textContent = SUB_TITLES[type] || '';
            let body = $('thief-book-subbody');
            body.innerHTML = '';
            if (type === 'shelf') renderShelf(body);
            else if (type === 'bookmark') renderBookmarks(body);
            else if (type === 'toc') renderToc(body);
            else if (type === 'help') renderHelp(body);
            $('thief-book-subpanel').classList.add('tb-sub-open');
            if (settingsEl) settingsEl.scrollTop = 0;
            openSettings();
        }
        function closeSubpage() {
            currentSubpage = '';
            $('thief-book-subpanel').classList.remove('tb-sub-open');
        }
        $('thief-book-subback').addEventListener('click', function(e){ e.stopPropagation(); closeSubpage(); });
        // 面板触发：鼠标停在左下角文字区 1.2 秒，或点击左下角，均可弹出
        const SETTINGS_HOVER_DELAY = 1200;
        let settingsHoverTimer = null;
        let leftCornerEl = $('thief-book-leftCorner');
        let settingsEl = $('thief-book-settings');
        // 面板与触发区随显示行数抬高，始终位于阅读行上方，避免遮挡正文
        function syncPanelOffset() {
            let base = maxLines * 20 + 12; // 阅读行高度 + 间距
            settingsEl.style.bottom = base + 'px';
            leftCornerEl.style.height = (base + 12) + 'px';
        }
        syncPanelOffset();
        function openSettings() {
            settingsEl.classList.add('tb-settings-open');
            if (settingsHoverTimer) { clearTimeout(settingsHoverTimer); settingsHoverTimer = null; }
        }
        function closeSettings() {
            settingsEl.classList.remove('tb-settings-open');
            if (settingsHoverTimer) { clearTimeout(settingsHoverTimer); settingsHoverTimer = null; }
        }
        leftCornerEl.addEventListener('mouseenter', function(){
            if (settingsHoverTimer) clearTimeout(settingsHoverTimer);
            settingsHoverTimer = setTimeout(function(){
                openSettings();
                settingsHoverTimer = null;
            }, SETTINGS_HOVER_DELAY);
        });
        leftCornerEl.addEventListener('mouseleave', function(){
            if (settingsHoverTimer) { clearTimeout(settingsHoverTimer); settingsHoverTimer = null; }
            closeSettings();
        });
        leftCornerEl.addEventListener('click', function(){
            openSettings();
        });

        // 悬浮窗默认放右下角（距右、下各 12px），已拖过则沿用保存的位置
        let defLeft = Math.max(10, (window.innerWidth || 1200) - 136 - 12) + "px";
        let defTop = Math.max(10, (window.innerHeight || 800) - 32 - 12) + "px";
        let savedLeft = GM_getValue("thief-book-mouseshortcuts-left", defLeft);
        let savedTop = GM_getValue("thief-book-mouseshortcuts-top", defTop);
        let mouseShortcutEl = $('thief-book-mouseShortcuts');
        mouseShortcutEl.style.left = savedLeft;
        mouseShortcutEl.style.top = savedTop;

        // 字体清单：从系统常见已装字体中选择（浏览器无法枚举全部系统字体，附自定义输入）
        const FONT_OPTIONS = [
            ['Arial, "Microsoft YaHei", sans-serif', '系统默认（Arial / 微软雅黑）'],
            ['"PingFang SC", sans-serif', '苹方 PingFang SC'],
            ['"Songti SC", "STSong", serif', '宋体 Songti SC'],
            ['"Heiti SC", "STHeiti", sans-serif', '黑体 Heiti SC'],
            ['"Kaiti SC", "STKaiti", serif', '楷体 Kaiti SC'],
            ['"STFangsong", serif', '仿宋 STFangsong'],
            ['"Yuanti SC", sans-serif', '圆体 Yuanti SC'],
            ['"Hiragino Sans GB", sans-serif', '冬青黑体 Hiragino Sans GB'],
            ['Georgia, serif', 'Georgia'],
            ['"Times New Roman", serif', 'Times New Roman'],
            ['Menlo, Monaco, monospace', 'Menlo / Monaco（等宽）'],
            ['"Courier New", monospace', 'Courier New（等宽）'],
            ['__CUSTOM__', '自定义字体名…']
        ];
        let fontSelect = $('thief-book-fontSelect');
        FONT_OPTIONS.forEach(function(opt){
            let o = document.createElement('option');
            o.value = opt[0]; o.textContent = opt[1];
            fontSelect.appendChild(o);
        });
        let isCustomFont = !FONT_OPTIONS.some(o => o[0] === customFont);
        fontSelect.value = isCustomFont ? '__CUSTOM__' : customFont;
        $('thief-book-customFontRow').style.display = isCustomFont ? 'flex' : 'none';
        $('thief-book-customFontInput').value = isCustomFont ? customFont : '';

        // 书名号显示当前书名（优先用书架/OPF 解析出的书名，否则从文件名提取）
        function prettyBookTitle(name) {
            if (!name) return '';
            let entry = shelf && shelf[name];
            if (entry && entry.title) return '《' + entry.title + '》';
            let base = name.replace(/\.(txt|epub)$/i, '');
            // 已有书名号的直接保留《...》部分
            let m = base.match(/《([^》]+)》/);
            if (m) return '《' + m[1] + '》';
            return '《' + base + '》';
        }
        function updateBookTitleBar(name) {
            let bar = $('thief-book-bookname-bar');
            let bookEl = $('thief-book-barBook');
            if (!bar || !bookEl) return;
            if (name) { bookEl.textContent = '当前阅读：' + prettyBookTitle(name); bar.style.display = 'flex'; }
            else { bookEl.textContent = ''; bar.style.display = 'none'; }
            updateTopBarMeta();
        }
        // 顶部栏：章节名称 + 总体阅读进度 + 上下章按钮禁用态（随翻页/章节变化刷新）
        function updateTopBarMeta() {
            let meta = $('thief-book-barMeta');
            let chapEl = $('thief-book-barChap');
            let prevBtn = $('thief-book-barPrevChap');
            let nextBtn = $('thief-book-barNextChap');
            if (!meta) return;
            if (!bookmode) { meta.textContent = ''; if (chapEl) chapEl.textContent = ''; return; }
            let pct = lines.length > 1 ? (pointer / (lines.length - 1) * 100).toFixed(1) + '%' : '0.0%';
            let items = parseToc();
            let idx = currentChapterIndex();
            let chapName = (idx >= 0 && items[idx]) ? items[idx].title : '';
            if (chapEl) { chapEl.textContent = chapName; chapEl.title = chapName; }
            meta.textContent = '阅读进度：' + pct;
            if (prevBtn) prevBtn.disabled = !(items.length && idx > 0);
            if (nextBtn) nextBtn.disabled = !(items.length && idx >= 0 && idx < items.length - 1);
        }
        updateBookTitleBar(currentBookName);

        fileCoder = normCoder(fileCoder);
        setCoderSelect(fileCoder);
        // 编码下拉框：选择目标编码后直接切换
        $('thief-book-coderSelect').addEventListener('change', function(){ applyCoder(this.value); });
        updateShelfCount();
        applyOpacity(opacityVal);
        applyTextBg();
        parseText(false);

        // ---------- 外观控件 ----------
        $('thief-book-colorPicker').addEventListener('input', function(){
            customColor = this.value;
            document.documentElement.style.setProperty("--thief-book-font-color", customColor);
            $('thief-book-colorText').innerText = customColor;
            GM_setValue("thief-book-custom-color", customColor);
        });
        $('thief-book-bgToggle').addEventListener('change', function(){
            textBgEnabled = this.checked;
            applyTextBg();
            GM_setValue("thief-book-textbg-enabled", textBgEnabled);
        });
        $('thief-book-bgColorPicker').addEventListener('input', function(){
            textBgColor = this.value;
            $('thief-book-bgColorText').innerText = textBgColor;
            applyTextBg();
            GM_setValue("thief-book-textbg-color", textBgColor);
        });
        $('thief-book-opacitySlider').addEventListener('input', function(){
            opacityVal = this.value;
            $('thief-book-opacityText').innerText = Math.round(opacityVal * 100) + '%';
            applyOpacity(opacityVal);
            GM_setValue("thief-book-opacity", opacityVal);
        });
        $('thief-book-floatOpacitySlider').addEventListener('input', function(){
            floatOpacityVal = parseFloat(this.value);
            $('thief-book-floatOpacityText').innerText = Math.round(floatOpacityVal * 100) + '%';
            document.documentElement.style.setProperty("--thief-book-float-opacity", floatOpacityVal);
            GM_setValue("thief-book-float-opacity", floatOpacityVal);
        });
        function applyCustomFont(fontStr) {
            customFont = fontStr;
            document.documentElement.style.setProperty("--thief-book-font-family", fontStr);
            GM_setValue("thief-book-font-family", fontStr);
            applyLineWidth(); // 进度列宽随字体变化
            if (bookmode) reflowForLayout();
        }
        $('thief-book-fontSelect').addEventListener('change', function(){
            if (this.value === '__CUSTOM__') {
                $('thief-book-customFontRow').style.display = 'flex';
                $('thief-book-customFontInput').focus();
            } else {
                $('thief-book-customFontRow').style.display = 'none';
                applyCustomFont(this.value);
            }
        });
        $('thief-book-customFontInput').addEventListener('input', function(){
            if (this.value.trim()) applyCustomFont(this.value.trim());
        });
        $('thief-book-timerIntervalSlider').addEventListener('input', function(){
            timerInterval = parseInt(this.value);
            $('thief-book-timerIntervalText').innerText = (timerInterval / 1000).toFixed(1) + 's';
            GM_setValue("thief-book-timer-interval", timerInterval);
            if (timer) { clearTimer(); startTimer(); } // 翻页中实时生效
        });
        // 行宽/字号变化时：重算切行宽度与进度列宽，按正文指纹锚点重排（停在同一段文字）
        // immediate=true 用于字号按钮点击；行宽滑块拖动走防抖，避免每个 input 全本重排卡顿
        function reflowForLayout(immediate) {
            applyLineWidth();
            recalcLineLength();
            if (!bookmode) return;
            if (reflowTimer) { clearTimeout(reflowTimer); reflowTimer = null; }
            if (immediate) {
                parseText(true, getAnchorFingerprint());
            } else {
                let fp = getAnchorFingerprint();
                reflowTimer = setTimeout(function(){ reflowTimer = null; parseText(true, fp); }, 60);
            }
        }
        $('thief-book-increaseFontsize').addEventListener('click', function(){
            fontSizeVal = Math.min(60, fontSizeVal + 1);
            document.documentElement.style.setProperty("--thief-book-font-size", fontSizeVal + "px");
            $('thief-book-fontSizeText').innerText = fontSizeVal;
            GM_setValue("thief-book-font-size-val", fontSizeVal);
            reflowForLayout(true);
        });
        $('thief-book-decreaseFontsize').addEventListener('click', function(){
            fontSizeVal = Math.max(6, fontSizeVal - 1);
            document.documentElement.style.setProperty("--thief-book-font-size", fontSizeVal + "px");
            $('thief-book-fontSizeText').innerText = fontSizeVal;
            GM_setValue("thief-book-font-size-val", fontSizeVal);
            reflowForLayout(true);
        });
        // 阅读行固定像素宽度（每行字数随之自动适应），实时生效
        $('thief-book-lineWidthSlider').addEventListener('input', function(){
            lineWidthPx = parseInt(this.value);
            $('thief-book-lineWidthText').innerText = lineWidthPx + 'px';
            applyLineWidth();
            GM_setValue("thief-book-line-width-px", lineWidthPx);
            reflowForLayout(false);
        });

        // 显示行数（1~3 行）
        function highlightLineCount() {
            let btns = $('thief-book-lineCount').children;
            for (let i = 0; i < btns.length; i++) {
                btns[i].classList.toggle('active', parseInt(btns[i].getAttribute('data-lines')) === maxLines);
            }
        }
        $('thief-book-lineCount').addEventListener('click', function(e){
            let btn = e.target.closest ? e.target.closest('.tb-lc-btn') : null;
            if (!btn) return;
            e.stopPropagation();
            let n = parseInt(btn.getAttribute('data-lines'));
            if (![1, 2, 3].includes(n)) return;
            maxLines = n;
            GM_setValue("thief-book-max-lines", maxLines);
            highlightLineCount();
            syncPanelOffset();
            printLine();
        });
        highlightLineCount();

        // 阅读位置切换器（与显示行数同款独立按钮）
        $('thief-book-linePosSeg').addEventListener('click', function(e){
            let btn = e.target.closest ? e.target.closest('.tb-lc-btn') : null;
            if (!btn) return;
            e.stopPropagation();
            linePos = btn.getAttribute('data-pos');
            if (!['bl','br','tl','tr'].includes(linePos)) return;
            GM_setValue("thief-book-line-pos", linePos);
            for (let i = 0; i < this.children.length; i++) {
                this.children[i].classList.toggle('active', this.children[i].getAttribute('data-pos') === linePos);
            }
            applyLinePos();
        });
        // 行首进度开关（隐藏后阅读行首不再显示百分比，正文满宽）
        $('thief-book-lineProgressToggle').addEventListener('change', function(){
            showLineProgress = this.checked;
            GM_setValue("thief-book-show-line-progress", showLineProgress);
            printLine();
        });
        // 失焦暂停开关
        $('thief-book-pauseBlurToggle').addEventListener('change', function(){
            pauseOnBlur = this.checked;
            GM_setValue("thief-book-pause-on-blur", pauseOnBlur);
        });
        // 智能清理开关：切换前记录正文指纹，切换后按指纹定位，阅读位置不漂移
        $('thief-book-smartCleanToggle').addEventListener('change', function(){
            let fp = getAnchorFingerprint();
            smartClean = this.checked;
            GM_setValue("thief-book-smart-clean", smartClean);
            if (bookmode) parseText(true, fp);
        });

        // 阅读行（容器）固定像素宽度
        function applyLineWidth() {
            document.documentElement.style.setProperty("--thief-book-line-width-px", lineWidthPx + "px");
        }
        applyLineWidth();
        // 滑块已填充进度（--pct），随拖动与初始化同步
        function paintSlider(el) {
            let min = parseFloat(el.min || 0), max = parseFloat(el.max || 100), val = parseFloat(el.value);
            let pct = max > min ? ((val - min) / (max - min) * 100) : 0;
            el.style.setProperty("--pct", Math.max(0, Math.min(100, pct)) + "%");
        }
        function paintAllSliders() {
            let sliders = $('thief-book-settings').querySelectorAll('.tb-slider');
            for (let i = 0; i < sliders.length; i++) paintSlider(sliders[i]);
        }
        $('thief-book-settings').addEventListener('input', function(e){
            if (e.target && e.target.classList && e.target.classList.contains('tb-slider')) paintSlider(e.target);
        });
        paintAllSliders();
        // 阅读行位置：左下/右下/左上/右上（距边固定 2px）
        function applyLinePos() {
            let box = $('thief-book-lineBox');
            let m = lineMargin + 'px';
            let horiz = (linePos === 'br' || linePos === 'tr');
            let vert = (linePos === 'tl' || linePos === 'tr');
            box.style.left = horiz ? 'auto' : m;
            box.style.right = horiz ? m : 'auto';
            box.style.top = vert ? m : 'auto';
            box.style.bottom = vert ? 'auto' : '0px';
        }
        applyLinePos();
        function applyOpacity(val) {
            $('thief-book-lineBox').style.opacity = val;
        }
        function applyTextBg() {
            document.documentElement.style.setProperty("--thief-book-bg-color", textBgEnabled ? textBgColor : 'transparent');
        }

        // ---------- 打开/进度控件 ----------
        $('thief-book-selectFile').addEventListener('change', function(){ initBook(); });

        $('thief-book-timer').addEventListener('click', function(){
            if(timer){ clearTimer(); } else { startTimer(); }
        });
        $('thief-book-speak').addEventListener('click', function(){
            if(speaking){ stopSpeak(); } else { startSpeak(); }
        });
        $('thief-book-speakRateSlider').addEventListener('input', function(){
            speakRateVal = parseFloat(this.value);
            $('thief-book-speakRateText').innerText = speakRateVal.toFixed(1) + 'x';
            GM_setValue("thief-book-speak-rate", speakRateVal);
        });
        // ---------- 语音朗读（Web Speech API） ----------
        function pickVoice() {
            if (!('speechSynthesis' in window)) return null;
            let voices = window.speechSynthesis.getVoices() || [];
            // 优先中文语音
            return voices.find(v => /^zh|cmn/i.test(v.lang)) || null;
        }
        function startSpeak() {
            if (!('speechSynthesis' in window)) { alert("当前浏览器不支持语音朗读"); return; }
            if (!bookmode || lines.length === 0) { alert("请先打开一本书"); return; }
            if (timer) clearTimer();          // 与自动翻页互斥
            speaking = true;
            $('thief-book-speak').innerHTML = "⏹ 停止朗读";
            $('thief-book-speak').classList.add('active');
            $('thief-book-speakRateRow').style.display = 'flex';
            speakCurrentLine();
        }
        function stopSpeak() {
            speaking = false;
            if ('speechSynthesis' in window) { try { window.speechSynthesis.cancel(); } catch(e){} }
            $('thief-book-speak').innerHTML = "🔊 朗读";
            $('thief-book-speak').classList.remove('active');
            $('thief-book-speakRateRow').style.display = 'none';
        }
        function speakAdvanceOne() {
            if (pointer < lines.length - 1) {
                pointer++;
                if(lines.length > 1) progress = pointer / (lines.length - 1);
                printLine(); saveProgress();
            }
        }
        function speakCurrentLine() {
            if (!speaking) return;
            if (hide || pointer >= lines.length) { stopSpeak(); return; }
            let content = (lines[pointer] || '').replace(/^[　\s]+|[　\s]+$/g, '');
            if (!content) { // 空行直接翻过去
                if (pointer < lines.length - 1) { speakAdvanceOne(); speakCurrentLine(); }
                else stopSpeak();
                return;
            }
            let u = new SpeechSynthesisUtterance(content);
            u.lang = 'zh-CN';
            u.rate = speakRateVal;
            let voice = pickVoice();
            if (voice) u.voice = voice;
            u.onend = function(){
                if (!speaking) return;
                if (pointer < lines.length - 1) { speakAdvanceOne(); speakCurrentLine(); }
                else stopSpeak();
            };
            u.onerror = function(){ stopSpeak(); };
            try { window.speechSynthesis.speak(u); }
            catch(e) { stopSpeak(); }
        }
        $('thief-book-toc').addEventListener('click', function(e){
            toggleTocPanel();
            e.preventDefault();
        });
        $('thief-book-help').addEventListener('click', function(e){
            openSubpage('help');
            e.preventDefault();
        });
        $('thief-book-search').addEventListener('click', function(){
            $('thief-book-searchbox').style.display = "block";
            setTimeout(()=>$('thief-book-search-text').focus(), 100);
        });
        $('thief-book-search-next').addEventListener('click', function(){
            t_search($('thief-book-search-text').value, "next", pointer);
        });
        $('thief-book-search-prev').addEventListener('click', function(){
            t_search($('thief-book-search-text').value, "prev", pointer);
        });
        $('thief-book-search-close').addEventListener('click', function(){
            $('thief-book-searchbox').style.display = "none";
            saveProgress();
        });
        $('thief-book-showMouseShortcuts').addEventListener('click', function(){
            showMouseShortcuts = !showMouseShortcuts;
            $('thief-book-showMouseShortcuts').classList.toggle('active', showMouseShortcuts);
            printLine();
        });

        // ---------- 书架 ----------
        $('thief-book-shelfBtn').addEventListener('click', function(e){
            toggleShelfPanel();
            e.preventDefault();
        });

        function updateShelfCount() {
            $('thief-book-shelfCount').innerText = Object.keys(shelf).length;
        }
        // 全文与元数据分离存储，避免翻页时反复写入大文本
        function contentKey(name) { return "thief-book-content#" + name; }
        function getBookContent(name) {
            let c = GM_getValue(contentKey(name), null);
            if (typeof c === 'string') return c;
            // 兼容旧版：全文曾直接存在 shelf[name].content
            let old = shelf[name] && shelf[name].content;
            return typeof old === 'string' ? old : null;
        }
        function setBookContent(name, content) {
            try { GM_setValue(contentKey(name), content); return true; }
            catch(e) {
                try { GM_deleteValue(contentKey(name)); } catch(_) {}
                return false;
            }
        }
        function bookHasFull(name) {
            return typeof GM_getValue(contentKey(name), null) === 'string' ||
                   (shelf[name] && typeof shelf[name].content === 'string');
        }
        // 原始字节缓存：书架秒开时也能强制切换编码重解码
        // 用 gzip 压缩 + base64 存储，显著缩小体积（中文文本约压缩到 1/2），降低写盘与内存压力
        // 新键以 #gz 结尾，兼容读取旧版未压缩缓存
        function rawKey(name) { return "thief-book-raw#gz#" + name; }
        function rawKeyOld(name) { return "thief-book-raw#" + name; }
        function bufToBase64(buf) {
            let bytes = new Uint8Array(buf), chunks = [], size = 0x8000;
            for (let i = 0; i < bytes.length; i += size) {
                chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + size)));
            }
            return btoa(chunks.join(''));
        }
        function base64ToBuf(b64) {
            let bin = atob(b64), len = bin.length, bytes = new Uint8Array(len);
            for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
            return bytes.buffer;
        }
        function gzipBuf(buf) {
            if (typeof CompressionStream === 'undefined') return Promise.resolve(null);
            try {
                let stream = new Blob([buf]).stream().pipeThrough(new CompressionStream('gzip'));
                return new Response(stream).arrayBuffer().then(function(out){ return out; }).catch(function(){ return null; });
            } catch(e) { return Promise.resolve(null); }
        }
        function gunzipBuf(buf) {
            if (typeof DecompressionStream === 'undefined') return Promise.resolve(null);
            try {
                let stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
                return new Response(stream).arrayBuffer().then(function(out){ return out; }).catch(function(){ return null; });
            } catch(e) { return Promise.resolve(null); }
        }
        function getBookRaw(name) {
            let b64 = GM_getValue(rawKey(name), null);
            if (typeof b64 === 'string') {
                // 异步解压，避免同步大解码阻塞
                return gunzipBuf(base64ToBuf(b64)).then(function(out){ return out || base64ToBuf(b64); });
            }
            let old = GM_getValue(rawKeyOld(name), null); // 兼容旧版未压缩缓存
            if (typeof old === 'string') {
                try { return Promise.resolve(base64ToBuf(old)); } catch(e) { return Promise.resolve(null); }
            }
            return Promise.resolve(null);
        }
        function setBookRaw(name, buf) {
            if (!buf) return Promise.resolve(false);
            return gzipBuf(buf).then(function(gz){
                let payload = gz ? bufToBase64(gz) : bufToBase64(buf);
                // 若压缩后仍存不下（无 gz 标记则回退旧键），逐个尝试
                let key = gz ? rawKey(name) : rawKeyOld(name);
                try { GM_setValue(key, payload); return true; }
                catch(e) { try { GM_deleteValue(key); } catch(_) {} return false; }
            }).catch(function(){ return false; });
        }
        function delBookRaw(name) {
            try { GM_deleteValue(rawKey(name)); } catch(e) {}
            try { GM_deleteValue(rawKeyOld(name)); } catch(e) {}
        }
        function persistShelf() {
            try { GM_setValue("thief-book-shelf", shelf); return true; }
            catch(e) {
                // 超限时自动降级：删除所有已缓存全文，仅保留元数据+进度
                let cleared = 0;
                for (let k in shelf) {
                    if (bookHasFull(k)) {
                        try { GM_deleteValue(contentKey(k)); } catch(_) {}
                        delBookCover(k);
                        shelf[k].content = null; shelf[k].large = true; cleared++;
                    }
                }
                try {
                    GM_setValue("thief-book-shelf", shelf);
                    alert("浏览器存储已满，已自动把书架中的小说改为「仅记录进度」模式（" + cleared + " 本），下次点开时选择原文件即可续读。");
                    return true;
                } catch(e2) {
                    alert("书架保存失败：超出浏览器存储上限，建议清理书架中的书籍。");
                    return false;
                }
            }
        }
        // ---------- 书籍封面与元数据 ----------
        function coverKey(name) { return "thief-book-cover#" + name; }
        function getBookCover(name) { return GM_getValue(coverKey(name), null); }
        function setBookCover(name, dataUrl) {
            if (!dataUrl) return;
            try { GM_setValue(coverKey(name), dataUrl); } catch(e) {}
        }
        function delBookCover(name) { try { GM_deleteValue(coverKey(name)); } catch(e) {} }
        // 默认封面：按书名生成一张渐变书本封面（SVG dataURL，无需存储）
        function defaultCover(title, author) {
            let t = (title || '书').replace(/[《》]/g, '');
            let ch = t.charAt(0) || '书';
            let short = t.length > 8 ? t.slice(0, 8) + '…' : t;
            let palette = [['#5b8def','#3a63c8'],['#e07a5f','#c2543c'],['#52b788','#2d8a62'],
                           ['#9b72cf','#7246ad'],['#e9a23b','#c47a1c'],['#4a90a4','#2b6b7d']];
            let hash = 0; for (let i=0;i<t.length;i++) hash = (hash*31 + t.charCodeAt(i)) >>> 0;
            let p = palette[hash % palette.length];
            let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="168">' +
                '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
                '<stop offset="0" stop-color="'+p[0]+'"/><stop offset="1" stop-color="'+p[1]+'"/></linearGradient></defs>' +
                '<rect width="120" height="168" rx="6" fill="url(#g)"/>' +
                '<rect x="8" y="8" width="104" height="152" rx="3" fill="none" stroke="rgba(255,255,255,.35)"/>' +
                '<text x="60" y="72" font-size="42" font-weight="bold" fill="#fff" text-anchor="middle" font-family="sans-serif">'+ch+'</text>' +
                '<text x="60" y="122" font-size="11" fill="rgba(255,255,255,.92)" text-anchor="middle" font-family="sans-serif">'+short.replace(/[<>&]/g,'')+'</text>' +
                '</svg>';
            return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        }
        // 从文件名/文本解析书名与作者
        function parseBookMeta(name, textContent, extracted) {
            let title = (extracted && extracted.title) || '';
            let author = (extracted && extracted.author) || '';
            let base = (name || '').replace(/\.(txt|epub)$/i, '');
            if (!title) {
                let m = base.match(/《([^》]+)》/);
                title = m ? m[1] : base.replace(/作者[:：].*$/i, '').replace(/\([^)]*\)/g, '').trim();
            }
            if (!author) {
                let m = base.match(/作者[:：]\s*([^\s(（]+)/i);
                if (m) author = m[1];
                else if (textContent) {
                    let head = textContent.slice(0, 1500);
                    let a = head.match(/作者[：:]\s*([^\s，。,\n]{1,20})/);
                    if (a) author = a[1];
                }
            }
            return { title: title || base || '未命名', author: author || '' };
        }

        // 收录/更新到书架：≤30MB 存全文（独立键），否则只存元数据+MD5
        function addToShelf(content, meta) {
            if(!currentBookName) return;
            meta = meta || {};
            let isLarge = !!meta.large;
            let entry = shelf[currentBookName] || {};
            let storedContent = false;
            if (!isLarge && typeof content === 'string') {
                storedContent = setBookContent(currentBookName, content);
                isLarge = !storedContent; // 存不下则降级为仅进度
            }
            let bm = parseBookMeta(currentBookName, content, { title: meta.title, author: meta.author });
            if (meta.cover) setBookCover(currentBookName, meta.cover);
            shelf[currentBookName] = {
                title: bm.title,
                author: bm.author,
                md5: meta.md5 || entry.md5 || null,
                size: meta.size || entry.size || 0,
                large: isLarge,
                toc: meta.toc !== undefined ? meta.toc : (entry.toc || null),
                progress: progress,
                coder: fileCoder,
                lineLength: lineLength,
                lastRead: Date.now()
            };
            delete shelf[currentBookName].content; // 不再把全文塞进元数据
            persistShelf();
            updateShelfCount();
            // 此时已解析出真实书名(OPF dc:title / 文件名元数据)，刷新顶部栏避免停留在文件名
            updateBookTitleBar(currentBookName);
        }
        // 更新书架中当前书的某个字段（不重复存全文）
        function saveShelfField(field, value) {
            if(!bookmode || !currentBookName || !shelf[currentBookName]) return;
            shelf[currentBookName][field] = value;
            shelf[currentBookName].lastRead = Date.now();
            persistShelf();
        }
        function removeFromShelf(name) {
            let bm = parseBookMeta(name, null, { title: shelf[name] && shelf[name].title, author: shelf[name] && shelf[name].author });
            delete shelf[name];
            // 清空这本书的全部缓存：全文、原始字节(gzip+旧键)、封面、书签
            try { GM_deleteValue(contentKey(name)); } catch(e) {}
            delBookRaw(name);
            delBookCover(name);
            try { delete allBookmarks[name]; GM_setValue("thief-book-manual-bookmarks", allBookmarks); } catch(e) {}
            // 若正在阅读这本书，立即关闭阅读并恢复初始状态
            if (currentBookName === name) {
                stopSpeak();
                clearTimer();
                bookmode = false;
                currentBookName = "";
                currentFileBuffer = null;
                epubToc = null;
                tocCache = null;
                cleanCache = { src: null, out: null };
                cleanOffsetMap = [];
                progress = 0;
                pointer = 0;
                displayOffset = 0;
                displayEnd = 0;
                displayStack = [];
                lines = [];
                lineStarts = [];
                cleanText = "";
                text = '点击阅读行区域打开设置，选择小说开始阅读';
                try { GM_deleteValue("thief-book-bookname"); } catch(e) {}
                try { GM_deleteValue("thief-book-progress"); } catch(e) {}
                updateBookTitleBar('');
                printLine();
            }
            persistShelf();
            updateShelfCount();
            if (currentSubpage === 'shelf') renderShelf($('thief-book-subbody'));
            showToast('已从书架移除并清空缓存：《' + bm.title + '》');
        }
        function applyShelfEntry(name, entry) {
            currentBookName = name;
            updateBookTitleBar(name);
            text = getBookContent(name);
            currentFileBuffer = null; // 先清空，异步恢复原始字节，避免切换串书
            getBookRaw(name).then(function(buf){ if (currentBookName === name) currentFileBuffer = buf; });
            epubToc = entry.toc || null;
            fileCoder = /\.epub$/i.test(name) ? 'utf-8' : normCoder(entry.coder || fileCoder);
            recalcLineLength(); // 字数由当前行宽与字号自动适应
            progress = entry.progress || 0;
            setCoderSelect(fileCoder);
            applyLineWidth();
            bookmode = true;
            document.getElementById('thief-book-settings').classList.add('thief-book-semi-hide');
            parseText(true);
            hide = false;
            printLine();
            closeSubpage();
        }
        function openFromShelf(name) {
            let entry = shelf[name];
            if(!entry) return;
            closeSubpage();
            if(bookHasFull(name)) {
                // 已缓存全文：直接秒开
                applyShelfEntry(name, entry);
            } else {
                // 大书：只存了 MD5+进度，请用户重选文件校验续读
                pendingBookName = name;
                let pct = Math.round((entry.progress || 0) * 100);
                let sizeStr = entry.size ? (entry.size / 1024 / 1024).toFixed(1) + 'MB' : '';
                alert("《" + name + "》" + (sizeStr ? '（' + sizeStr + '）' : '') + "超过 30MB，未保存全文。\n" +
                      "请在接下来的窗口中选择该 .txt 文件，将用 MD5 校验并恢复到上次进度（" + pct + "%）。" +
                      "\n注：浏览器不允许脚本自动读取本地文件，这一步需手动选一次。");
                let input = $('thief-book-selectFile');
                input.value = '';
                input.click();
            }
        }
        function toggleShelfPanel() { openSubpage('shelf'); }
        function renderShelf(panel) {
            panel.innerHTML = '';
            let names = Object.keys(shelf).sort((a,b) => (shelf[b].lastRead||0) - (shelf[a].lastRead||0));
            if(names.length === 0) {
                panel.innerHTML = '<div class="tb-empty">书架为空<br>打开的小说会自动收录</div>';
                return;
            }
            names.forEach(function(name){
                let entry = shelf[name];
                let pct = Math.round((entry.progress || 0) * 100);
                let hasFull = bookHasFull(name);
                let bm = parseBookMeta(name, null, { title: entry.title, author: entry.author });
                let cover = getBookCover(name) || defaultCover(bm.title, bm.author);
                let sub = (bm.author ? bm.author + ' · ' : '') + '进度 ' + pct + '%' +
                          (hasFull ? '' : ' · 需选文件');
                let div = document.createElement('div');
                div.className = 'tb-item tb-shelf-item';
                div.title = hasFull ? ('点击打开：' + bm.title) : ('点击后需选择原文件续读：' + bm.title);
                div.innerHTML =
                    '<img class="tb-cover" alt="">' +
                    '<div class="tb-item-main">' +
                    '  <div class="tb-item-name"></div>' +
                    '  <div class="tb-item-sub"></div>' +
                    '</div>' +
                    '<span class="tb-item-del" title="从书架移除">×</span>';
                div.querySelector('.tb-cover').src = cover;
                div.querySelector('.tb-item-sub').textContent = sub;
                div.querySelector('.tb-item-name').textContent = '《' + bm.title + '》';
                div.addEventListener('click', function(e){
                    if(e.target.classList.contains('tb-item-del')) {
                        removeFromShelf(name);
                    } else {
                        openFromShelf(name);
                    }
                });
                panel.appendChild(div);
            });
        }

        // ---------- 书签 ----------
        $('thief-book-bookmark').addEventListener('click', function(e){
            toggleBookmarkPanel();
            e.preventDefault();
        });
        $('thief-book-bookmark').addEventListener('contextmenu', function(e){
            e.preventDefault();
            addBookmark();
        });
        function toggleBookmarkPanel() { openSubpage('bookmark'); }
        function curCharOffset() {
            return (lineStarts && pointer < lineStarts.length) ? lineStarts[pointer] : 0;
        }
        // 书签上下文：当前章节名 + 所在行前后文字预览
        function buildBookmarkInfo() {
            let chItems = parseToc();
            let chIdx = currentChapterIndex();
            let chap = chItems[chIdx] ? chItems[chIdx].title : '';
            let line = (lines[pointer] || '').trim().replace(/^[\u3000 \t]+/, '');
            let preview = line.substring(0, 24) + (line.length > 24 ? '…' : '');
            let pct = lines.length > 1 ? Math.round(pointer / (lines.length - 1) * 100) : 0;
            return { chap: chap, text: preview || 'Empty', pct: pct };
        }
        function addBookmark() {
            if(!bookmode || !currentBookName) { alert("请先打开一本书"); return; }
            let bms = allBookmarks[currentBookName] || [];
            let info = buildBookmarkInfo();
            bms.push({ pos: pointer, char: curCharOffset(), chap: info.chap,
                       text: info.text, pct: info.pct, time: new Date().toLocaleTimeString() });
            allBookmarks[currentBookName] = bms;
            GM_setValue("thief-book-manual-bookmarks", allBookmarks);
            showToast('🔖 书签已添加' + (info.chap ? '：' + info.chap : ''));
        }
        function removeBookmark(index) {
            if(!bookmode) return;
            let bms = allBookmarks[currentBookName];
            if(bms) {
                bms.splice(index, 1);
                allBookmarks[currentBookName] = bms;
                GM_setValue("thief-book-manual-bookmarks", allBookmarks);
                if (currentSubpage === 'bookmark') renderBookmarks($('thief-book-subbody'));
            }
        }
        function exportBookmarks() {
            let linesOut = [];
            Object.keys(allBookmarks).forEach(function(name){
                let bms = allBookmarks[name];
                if (!bms || !bms.length) return;
                linesOut.push('《' + name + '》');
                bms.forEach(function(bm, i){
                    linesOut.push('  ' + (i + 1) + '. ' + (bm.chap ? '[' + bm.chap + '] ' : '') +
                        (typeof bm.pct === 'number' ? bm.pct + '% · ' : '') + bm.text + '  (' + (bm.time || '') + ')');
                });
                linesOut.push('');
            });
            if (!linesOut.length) { alert('暂无书签可导出'); return; }
            try {
                let blob = new Blob([linesOut.join('\n')], { type: 'text/plain;charset=utf-8' });
                let a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = '摸鱼阅读器-书签.txt';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(function(){ URL.revokeObjectURL(a.href); }, 1000);
            } catch(e) { alert('导出失败：' + e.message); }
        }
        function renderBookmarks(panel) {
            panel.innerHTML = '';
            let bms = allBookmarks[currentBookName];
            if(!bms || bms.length === 0) {
                panel.innerHTML = '<div class="tb-empty">暂无书签<br>右键「书签」或按 Alt+B 添加</div>';
                return;
            }
            // 顶部导出栏
            let bar = document.createElement('div');
            bar.className = 'tb-toc-search';
            bar.innerHTML = '<span style="flex:1;font-size:12px;color:#64748b">共 ' + bms.length + ' 个书签</span>' +
                '<span id="thief-book-exportBm" class="tb-chap-btn" title="导出全部书签为 txt">⬇ 导出</span>';
            panel.appendChild(bar);
            bar.querySelector('#thief-book-exportBm').addEventListener('click', function(e){
                e.stopPropagation(); exportBookmarks();
            });
            bms.forEach((bm, index) => {
                let div = document.createElement('div');
                div.className = 'tb-item';
                let sub = (bm.chap ? bm.chap + ' · ' : '') + (typeof bm.pct === 'number' ? bm.pct + '% · ' : '') + '[' + (bm.time || '') + ']';
                div.innerHTML =
                    '<div class="tb-item-main">' +
                    '  <div class="tb-item-name"></div>' +
                    '  <div class="tb-item-sub"></div>' +
                    '</div>' +
                    '<span class="tb-item-del" title="删除书签">×</span>';
                div.querySelector('.tb-item-name').textContent = bm.text;
                div.querySelector('.tb-item-sub').textContent = sub;
                div.addEventListener('click', function(e){
                    if(e.target.classList.contains('tb-item-del')) {
                        removeBookmark(index);
                    } else {
                        gotoBookmark(bm);
                        closeSubpage();
                    }
                });
                panel.appendChild(div);
            });
        }
        function gotoBookmark(bm) {
            if (typeof bm.char === 'number') gotoLine(offsetToLine(bm.char));
            else gotoLine(bm.pos);
        }
        function addBookmarkSilent() {
            if(!bookmode || !currentBookName) return;
            let bms = allBookmarks[currentBookName] || [];
            let info = buildBookmarkInfo();
            bms.push({ pos: pointer, char: curCharOffset(), chap: info.chap,
                       text: info.text, pct: info.pct, time: new Date().toLocaleTimeString() });
            allBookmarks[currentBookName] = bms;
            GM_setValue("thief-book-manual-bookmarks", allBookmarks);
            showToast('🔖 书签已添加' + (info.chap ? '：' + info.chap : ''));
        }

        // ---------- 自动解析目录 ----------
        // 在 cleanText（按段落）上识别章节标题，再按字符偏移映射到折行后的行号，
        // 避免标题被行宽截断或与正文粘连导致漏识别；epub 直接使用自带目录。
        function offsetToLine(offset) {
            if (!lineStarts || lineStarts.length === 0) return 0;
            let lo = 0, hi = lineStarts.length - 1, ans = 0;
            while (lo <= hi) {
                let mid = (lo + hi) >> 1;
                if (lineStarts[mid] <= offset) { ans = mid; lo = mid + 1; }
                else hi = mid - 1;
            }
            return ans;
        }
        function parseToc() {
            if (!bookmode || lines.length === 0) return [];
            let key = currentBookName + '|' + lines.length + '|' + lineLength;
            if (tocCache && tocCache.key === key) return tocCache.items;

            let items = [];
            if (epubToc && epubToc.length) {
                // epub 自带 OPF/NCX/nav 目录，最准确
                // epubToc.offset 是原始 text 坐标；开启「文本优化」时 cleanText 坐标系不同，需先映射
                epubToc.forEach(function(e){
                    let off = smartClean ? origToCleanOffset(e.offset) : e.offset;
                    items.push({ pos: Math.min(lines.length - 1, offsetToLine(off)), title: e.title });
                });
            } else {
                const NUM = '[零〇一二三四五六七八九十百千万两0-9]+';
                // 强特征：明确的章节/卷标记。章节标题常含 ？！，： 等标点，故不再一律排除标点
                const CHAP = new RegExp('^\\s*[【\\[「『]?第' + NUM + '[章节回卷集部篇][】\\]」』]?');
                const STRONG_EXTRA = /^\s*(序章|楔子|前言|引子|自序|序言|后记|尾声|终章|番外|附录|外传|终曲|幕间)/;
                const ENGLISH = /^\s*(Chapter|CHAPTER|Part|PART|Section|SECTION)\s+[0-9IVXLCDM]+\b/i;
                // 弱特征：纯数字编号，需严格过滤正文列表
                const WEAK = new RegExp('^\\s*' + NUM + '[、.．)）]\\s*\\S');
                const PUNCT = /[。！？!?；;，,：:""''“”‘’]/;
                const PROSE = /说|道|把|被|他|她|它|我|你|们|这|那|的|了|是|在/;
                let seen = new Set();
                let offset = 0;
                let paras = cleanText.split('\n');
                for (let p = 0; p < paras.length; p++) {
                    let raw = paras[p];
                    let t = raw.trim().replace(/^[\s　]+|[\s　]+$/g, '');
                    if (!t) { offset += raw.length + 1; continue; }
                    let periods = (t.match(/[。]/g) || []).length;
                    let isChap = CHAP.test(t) && t.length <= 60 && periods <= 1 &&
                        // 排除「第一部分，是一股…」这类正文：含「部分/章节」后接长叙述且含多个逗号与句号
                        !(periods >= 1 && (t.match(/[，,]/g) || []).length >= 2);
                    let isExtra = STRONG_EXTRA.test(t) && t.length <= 40 && !PUNCT.test(t);
                    let isEng = ENGLISH.test(t) && t.length <= 60 && periods <= 1;
                    let isWeak = t.length <= 24 && !PUNCT.test(t) && !PROSE.test(t) && WEAK.test(t);
                    if (isChap || isExtra || isEng || isWeak) {
                        let lineIdx = offsetToLine(offset);
                        if (!seen.has(lineIdx)) {
                            seen.add(lineIdx);
                            items.push({ pos: lineIdx, title: t });
                        }
                    }
                    offset += raw.length + 1;
                }
            }
            tocCache = { key: key, items: items };
            return items;
        }
        function toggleTocPanel() { openSubpage('toc'); }
        const VOL_RE = /^\s*第[零〇一二三四五六七八九十百千万两0-9]+[卷部篇集]/;
        function renderToc(panel) {
            let items = parseToc();
            panel.innerHTML = '';
            if (!bookmode) {
                panel.innerHTML = '<div class="tb-empty">请先打开一本小说<br>将自动识别章节目录</div>';
                return;
            }
            if (items.length === 0) {
                panel.innerHTML = '<div class="tb-empty">未识别到章节标题<br>支持「第X章/回/节」「序章」「Chapter N」等格式<br>EPUB 会自动读取自带目录</div>';
                return;
            }
            // 搜索栏 + 定位当前章按钮
            let bar = document.createElement('div');
            bar.className = 'tb-toc-search';
            // 置顶在返回栏(.tb-subbar)正下方，随目录滚动始终可见
            let subbar = $('thief-book-subpanel') ? $('thief-book-subpanel').querySelector('.tb-subbar') : null;
            if (subbar && subbar.offsetHeight) bar.style.top = subbar.offsetHeight + 'px';
            bar.innerHTML = '<input type="text" placeholder="搜索章节标题…">' +
                '<span class="tb-toc-locate" title="定位到当前阅读章节">🎯 定位当前</span>' +
                '<span class="tb-toc-count">共 ' + items.length + ' 章</span>';
            panel.appendChild(bar);
            let input = bar.querySelector('input');
            let countEl = bar.querySelector('.tb-toc-count');
            let locateBtn = bar.querySelector('.tb-toc-locate');

            // 当前章索引（用于高亮与自动定位）
            let curIdx = currentChapterIndex();
            let curTitle = items[curIdx] ? items[curIdx].title : '';
            let curEl = null, firstMatchEl = null;
            let collapsedVols = new Set();
            let built = []; // [{ el, volEl, title, isVol }]

            function applyFilter() {
                let q = input.value.trim().toLowerCase();
                let shown = 0;
                // 搜索时忽略折叠、卷头仅在其下有命中时显示
                let volHasHit = {};
                built.forEach(function(b){
                    if (!b.isVol && b.volTitle && b.title.toLowerCase().includes(q)) volHasHit[b.volTitle] = true;
                });
                built.forEach(function(b){
                    let vis;
                    if (b.isVol) {
                        // 卷头始终显示（折叠时仅隐藏其下章节，否则整个卷消失无法再展开）
                        vis = q ? !!volHasHit[b.title] : true;
                    } else {
                        let hit = !q || b.title.toLowerCase().includes(q);
                        vis = hit && (q ? true : !collapsedVols.has(b.volTitle));
                    }
                    b.el.classList.toggle('tb-toc-hidden', !vis);
                    if (vis && !b.isVol) { shown++; if (!firstMatchEl) firstMatchEl = b.el; }
                });
                countEl.textContent = (q ? '匹配 ' + shown + ' 章' : '共 ' + items.length + ' 章');
            }

            // 卷标题判定：以「第X卷/部/篇」开头，且不含章/回/节编号（「第三卷 …第一百四十一章」是章节而非卷）
            const CHAP_NO_RE = /第[零〇一二三四五六七八九十百千万两0-9]+[章节回]/;
            function isVolTitle(t) { return VOL_RE.test(t) && !CHAP_NO_RE.test(t); }
            let curVol = '';
            items.forEach(function(it, idx){
                if (isVolTitle(it.title)) {
                    curVol = it.title;
                    let vol = document.createElement('div');
                    vol.className = 'tb-toc-vol' + (collapsedVols.has(it.title) ? ' collapsed' : '');
                    vol.innerHTML = '<span class="tb-vol-arrow">▼</span><span class="tb-vol-name"></span>';
                    vol.querySelector('.tb-vol-name').textContent = it.title;
                    vol.addEventListener('click', function(){
                        if (collapsedVols.has(it.title)) collapsedVols.delete(it.title);
                        else collapsedVols.add(it.title);
                        vol.classList.toggle('collapsed', collapsedVols.has(it.title));
                        applyFilter();
                    });
                    panel.appendChild(vol);
                    built.push({ el: vol, title: it.title, isVol: true });
                    return; // 卷头只作分组标题，不再重复渲染为章节行
                }
                let div = document.createElement('div');
                div.className = 'tb-item' + (it.title === curTitle ? ' tb-toc-item cur' : '');
                div.title = '跳转到：' + it.title;
                div.innerHTML = '<div class="tb-item-main"><div class="tb-item-name"></div></div>';
                div.querySelector('.tb-item-name').textContent = it.title;
                if (it.title === curTitle && !curEl) curEl = div;
                div.addEventListener('click', function(){
                    gotoLine(it.pos);
                    closeSubpage();
                });
                panel.appendChild(div);
                built.push({ el: div, title: it.title, volTitle: curVol, isVol: false });
            });
            input.addEventListener('input', function(){ firstMatchEl = null; applyFilter(); });
            function locateCurrent(){
                input.value = '';
                collapsedVols.clear();
                built.forEach(function(b){ if (b.isVol) b.el.classList.remove('collapsed'); });
                applyFilter();
                let target = curEl || firstMatchEl;
                let sub = $('thief-book-subpanel');
                if (target && sub) {
                    // 用子面板自身 scrollTop 定位，避免 scrollIntoView 带动宿主页面滚动
                    try {
                        let y = 0, el = target;
                        while (el && el !== sub) { y += el.offsetTop || 0; el = el.offsetParent; }
                        sub.scrollTop = Math.max(0, y - Math.max(0, (sub.clientHeight - target.offsetHeight) / 2));
                    } catch(e) {
                        if (target.scrollIntoView) try { target.scrollIntoView({ block: 'center' }); } catch(_) {}
                    }
                }
            }
            locateBtn.addEventListener('click', locateCurrent);
            // 自动定位到当前章节：renderToc 早于 tb-sub-open(面板 display:none)，
            // 需延后一拍等面板显示后再滚动，否则 scrollTop 对隐藏元素无效
            setTimeout(locateCurrent, 0);
        }
        // ---------- 使用说明（二级页面） ----------
        function renderHelp(panel) {
            let rows = [
                ['显隐（老板键）', 'F1'],
                ['上一行 / 下一行', ', / . 或鼠标滚轮'],
                ['自动翻页开关', 'Enter'],
                ['添加书签', 'Alt+B 或右键「书签」'],
                ['查看书签 / 书架 / 目录', '点击对应工具按钮'],
                ['切换编码', '右上角编码下拉框选择目标编码'],
                ['打开设置面板', '鼠标停在阅读行区域 1.2 秒或点击该区域'],
                ['关闭二级页面 / 弹窗', 'Esc 或点「‹ 返回」'],
                ['上一章 / 下一章', '顶部栏「◀ 上一章 / 下一章 ▶」按钮'],
                ['按百分比 / 章节跳转', '选模式、输入数值后点「跳转」确认'],
                ['目录搜索 / 折叠卷 / 定位当前', '目录页搜索框、点卷标题折叠、点「定位当前」回当前章'],
                ['导出书签', '书签页点「⬇ 导出」'],
                ['失焦自动暂停', '切标签/窗口暂停翻页与朗读（可关）']
            ];
            let html = '<div class="tb-help-line" style="font-weight:600;color:#222">📖 摸鱼阅读器 · 使用说明</div>' +
                '<div class="tb-help-line">打开任意网页后，点击「📂 选择文件」加载 .txt / .epub 小说，正文会以单行形式隐蔽显示在页面底部。</div>' +
                '<div class="tb-help-line" style="font-weight:600;color:#222">快捷键一览</div>';
            rows.forEach(r => {
                html += '<div class="tb-help-line"><span class="tb-help-k">' + r[1] + '</span>　' + r[0] + '</div>';
            });
            html += '<div class="tb-help-line" style="font-weight:600;color:#222">关于编码</div>' +
                '<div class="tb-help-line">打开文件会自动识别 UTF-8 / GB18030 / Big5 编码；若仍有乱码，在右上角编码下拉框中选择目标编码即可切换。</div>' +
                '<div class="tb-help-line" style="font-weight:600;color:#222">关于书架</div>' +
                '<div class="tb-help-line">≤30MB 的书缓存全文可秒开；超大书仅存 MD5 与进度，点开时需重新选择原文件核对续读。阅读进度、书签与外观设置自动保存。</div>';
            panel.innerHTML = html;
        }

        // ---------- 悬浮小窗拖拽 ----------
        mouseShortcutEl.addEventListener('mousedown', function(event){
            let xbox = event.clientX - mouseShortcutEl.offsetLeft;
            let ybox = event.clientY - mouseShortcutEl.offsetTop;
            function divOndrag(eve){
                mouseShortcutEl.style.left = (eve.clientX - xbox) + "px";
                mouseShortcutEl.style.top = (eve.clientY - ybox) + "px";
            }
            document.addEventListener('mousemove', divOndrag);
            document.addEventListener('mouseup', function(){
                document.removeEventListener("mousemove", divOndrag);
                GM_setValue("thief-book-mouseshortcuts-left", mouseShortcutEl.style.left);
                GM_setValue("thief-book-mouseshortcuts-top", mouseShortcutEl.style.top);
            });
        });
        mouseShortcutEl.addEventListener('wheel', function(event) {
            if(event.deltaY > 0){ if(!hide)nextLine(); }
            if(event.deltaY < 0){ if(!hide)preLine(); }
            event.stopPropagation(); event.preventDefault();
        });
        $('thief-book-onoffDiv').addEventListener('click', function(){ onOff(); });
        $('thief-book-prelineDiv').addEventListener('click', function(){ if(!hide)preLine(); });
        $('thief-book-nextlineDiv').addEventListener('click', function(){ if(!hide)nextLine(); });
        $('thief-book-timerOnoffDiv').addEventListener('click', function(){
            $('thief-book-timer').dispatchEvent(new Event('click'));
        });

        // ---------- 键盘 ----------
        window.addEventListener('keydown', function(e) {
            if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
            if (e.altKey && e.code === 'KeyB') { e.preventDefault(); if(!hide) addBookmarkSilent(); return; }
            if (e.code === 'Escape') {
                if (currentSubpage) { closeSubpage(); return; }
                $('thief-book-searchbox').style.display = "none";
                closeSettings();
                return;
            }
            if (e.code === keyNextLine) { if(!hide)nextLine(); }
            else if (e.code === keyPreLine) { if(!hide)preLine(); }
            else if (e.code === keyHide) { e.preventDefault(); onOff(); }
            else if (e.code === keyTimer) { if(!hide){ if(timer){clearTimer();} else{startTimer();} } }
        });

        // ---------- MD5 指纹（纯 JS，采样计算，避免大文件卡顿） ----------
        function md5Bytes(bytes) {
            function rotl(x, n) { return (x << n) | (x >>> (32 - n)); }
            const K = [];
            for (let i = 0; i < 64; i++) K.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
            const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
                       5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
                       4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
                       6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
            const bitLen = bytes.length * 8;
            const padLen = (((bytes.length + 8) >> 6) + 1) << 6;
            const buf = new Uint8Array(padLen);
            buf.set(bytes);
            buf[bytes.length] = 0x80;
            const dv = new DataView(buf.buffer);
            dv.setUint32(padLen - 8, bitLen >>> 0, true);
            dv.setUint32(padLen - 4, Math.floor(bitLen / 4294967296), true);
            let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
            const M = new Uint32Array(16);
            for (let off = 0; off < padLen; off += 64) {
                for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
                let A = a0, B = b0, C = c0, D = d0;
                for (let i = 0; i < 64; i++) {
                    let F, g;
                    if (i < 16) { F = (B & C) | (~B & D); g = i; }
                    else if (i < 32) { F = (D & B) | (~D & C); g = (5*i + 1) % 16; }
                    else if (i < 48) { F = B ^ C ^ D; g = (3*i + 5) % 16; }
                    else { F = C ^ (B | ~D); g = (7*i) % 16; }
                    F = (F + A + K[i] + M[g]) >>> 0;
                    A = D; D = C; C = B;
                    B = (B + rotl(F, S[i])) >>> 0;
                }
                a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
            }
            const out = new Uint8Array(16);
            const odv = new DataView(out.buffer);
            odv.setUint32(0, a0, true); odv.setUint32(4, b0, true);
            odv.setUint32(8, c0, true); odv.setUint32(12, d0, true);
            return Array.from(out, x => x.toString(16).padStart(2, '0')).join('');
        }
        function computeFileFingerprint(file, cb) {
            const size = file.size;
            const HEAD = 65536, TAIL = 65536, MID = 16384;
            const ranges = [[0, Math.min(HEAD, size)]];
            if (size > HEAD) ranges.push([Math.max(0, size - TAIL), size]);
            if (size > HEAD + TAIL + MID * 2) {
                ranges.push([Math.floor(size / 3), Math.floor(size / 3) + MID]);
                ranges.push([Math.floor(size * 2 / 3), Math.floor(size * 2 / 3) + MID]);
            }
            const parts = [];
            let idx = 0;
            function next() {
                if (idx >= ranges.length) {
                    let total = 8;
                    parts.forEach(p => total += p.byteLength);
                    const all = new Uint8Array(total);
                    const dv = new DataView(all.buffer);
                    dv.setUint32(0, size >>> 0, true);
                    dv.setUint32(4, Math.floor(size / 4294967296), true);
                    let pos = 8;
                    parts.forEach(p => { all.set(p, pos); pos += p.byteLength; });
                    cb(md5Bytes(all));
                    return;
                }
                const [s, e] = ranges[idx++];
                const fr = new FileReader();
                fr.onload = function(){ parts.push(new Uint8Array(fr.result)); next(); };
                fr.onerror = function(){ parts.push(new Uint8Array(0)); next(); };
                fr.readAsArrayBuffer(file.slice(s, e));
            }
            next();
        }

        // ---------- 阅读核心 ----------
        function initBook(forceCoder){
            let oSelect = $('thief-book-selectFile');
            let file = oSelect.files[0];
            if(!file) return;
            // 强制切换编码：消费上次点击编码标签记下的目标编码
            if (pendingForceCoder) { forceCoder = true; fileCoder = pendingForceCoder; pendingForceCoder = ""; }

            computeFileFingerprint(file, function(md5){
                // 优先用 MD5 匹配书架（即使文件被重命名也能识别），其次按文件名
                let matchedName = "";
                for (let k in shelf) {
                    if (shelf[k].md5 && shelf[k].md5 === md5) { matchedName = k; break; }
                }
                // 若是从书架点开的大书，用 MD5 校验所选文件是否为同一本
                if (pendingBookName && shelf[pendingBookName]) {
                    let target = shelf[pendingBookName];
                    if (target.md5 && md5 !== target.md5) {
                        alert("MD5 校验未通过：所选文件与书架中的《" + pendingBookName + "》内容不一致，已按新书打开。");
                        matchedName = "";
                    } else {
                        matchedName = pendingBookName;
                    }
                    pendingBookName = "";
                } else if (!matchedName && shelf[file.name]) {
                    matchedName = file.name;
                }

                currentBookName = matchedName || file.name;
                updateBookTitleBar(currentBookName);
                let entry = shelf[currentBookName];
                let keepProgress = false;

                if (entry && typeof entry.progress === 'number') {
                    progress = entry.progress;
                    keepProgress = true;
                    // 编码以打开时的内容自动识别为准；强制切换时保留用户指定编码
                    if (!forceCoder && entry.coder) fileCoder = entry.coder;
                } else if (GM_getValue("thief-book-bookname", "") === currentBookName) {
                    progress = parseFloat(GM_getValue("thief-book-progress", 0));
                    keepProgress = true;
                } else {
                    progress = 0;
                }
                recalcLineLength(); // 字数由当前行宽与字号自动适应
                setCoderSelect(fileCoder);
                applyLineWidth();
                GM_setValue("thief-book-bookname", currentBookName);
                bookmode = true;
                document.getElementById('thief-book-settings').classList.add('thief-book-semi-hide');

                loadTxt(file, keepProgress, md5, forceCoder);
            });
        }

        // ---------- 编码规范化与自动识别 ----------
        // gb2312 / gbk 统一映射到 gb18030（GB 系超集，浏览器 TextDecoder 原生支持）
        function normCoder(c) {
            if (!c) return 'utf-8';
            c = c.toLowerCase();
            if (c === 'gb2312' || c === 'gbk' || c === 'gb18030') return 'gb18030';
            return c;
        }
        // 中文高频字（简繁混合），用于给候选解码结果打分：正确编码命中率显著更高
        const COMMON_HANZI = new Set((
            '的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从' +
            '個說為來時國體學會發經動電書長門問間東車馬鳥風飛魚龍萬與專這那麼樣還過進運開關聽見語話讀寫對實際點幾張當後裡於著' +
            '，。！？：；、（）《》“”‘’…—·'
        ).split(''));
        function detectEncoding(buffer) {
            const bytes = new Uint8Array(buffer);
            const len = bytes.length;
            if (len === 0) return 'utf-8';
            // 1) BOM 优先
            if (len >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return 'utf-8';
            if (len >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) return 'utf-16le';
            if (len >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) return 'utf-16be';
            // 2) 采样前 64KB，末尾回退最多 4 字节，避免截断多字节字符导致 fatal 误判
            const end = Math.min(len, 65536);
            let sample = bytes.subarray(0, end);
            for (let trim = 0; trim <= 4; trim++) {
                let s = bytes.subarray(0, end - trim);
                // 只要有一个候选能严格解码就采用这个不被截断的采样
                let ok = CODER_LIST.some(enc => {
                    try { new TextDecoder(enc, { fatal: true }).decode(s); return true; }
                    catch(e) { return false; }
                });
                if (ok) { sample = s; break; }
            }
            let best = 'gb18030', bestScore = -1e9;
            for (let enc of CODER_LIST) {
                let str, strictOk = true;
                try { str = new TextDecoder(enc, { fatal: true }).decode(sample); }
                catch(e) { strictOk = false; str = new TextDecoder(enc).decode(sample); }
                let common = 0, cjk = 0, bad = 0;
                for (let i = 0; i < str.length; i++) {
                    let c = str.charCodeAt(i);
                    if (c >= 0x4E00 && c <= 0x9FFF) {
                        cjk++;
                        if (COMMON_HANZI.has(str[i])) common++;
                    } else if (c === 0xFFFD || (c < 0x20 && c !== 9 && c !== 10 && c !== 13)) {
                        bad++;
                    }
                }
                // 高频字命中是主要判据；CJK 占比次之；替换符/控制字符重罚；严格解码失败额外扣分
                let score = common * 5 + cjk * 0.5 - bad * 30 - (strictOk ? 0 : 500);
                // UTF-8 严格通过且含中文，给予强优先（GBK 字节流几乎不可能整体通过 UTF-8 严格校验）
                if (enc === 'utf-8' && strictOk && cjk > 0) score += 1000;
                if (score > bestScore) { bestScore = score; best = enc; }
            }
            return best;
        }
        function decodeWithCoder(buffer, coder) {
            return new TextDecoder(normCoder(coder)).decode(buffer);
        }
        // 判定解码结果是否为乱码（采样前 64KB）：替换符过多，或高频常用字占比极低且缺乏句末标点
        // 用它避免误切到 big5 / utf-8 导致满屏乱码、缓存污染与阅读体验崩坏
        function looksGarbled(text) {
            const sample = text.slice(0, 65536);
            if (!sample) return true;
            let cjk = 0, bad = 0, common = 0, punct = 0;
            for (let i = 0; i < sample.length; i++) {
                let c = sample.charCodeAt(i);
                if (c >= 0x4E00 && c <= 0x9FFF) {
                    cjk++;
                    if (COMMON_HANZI.has(sample[i])) common++;
                } else if (c === 0xFFFD) bad++;
                else if (c === 0x3002 || c === 0xFF01 || c === 0xFF1F || c === 0x002E || c === 0x0021 || c === 0x003F || c === 0x2026 || c === 0xFF0C || c === 0x3001) punct++;
            }
            if (bad / sample.length > 0.05) return true; // 大量替换符
            if (cjk > 1000 && (common / cjk < 0.08) && (punct / cjk < 0.01)) return true; // 伪合法乱码（如 big5 解 GBK）
            return false;
        }

        function loadTxt(file, keepProgress, md5, forceCoder) {
            let isEpub = /\.epub$/i.test(file.name);
            if (isEpub) {
                loadEpub(file).then(function(result){
                    text = result.text;
                    epubToc = result.toc || null;
                    currentFileBuffer = null;
                    setCoderSelect('utf-8'); // EPUB 固定 UTF-8
                    parseText(keepProgress);
                    // 写盘异步延后，避免同步写入全文阻塞主线程
                    setTimeout(function(){
                        addToShelf(text, { md5: md5, size: file.size, large: file.size > FULL_TEXT_LIMIT,
                            toc: epubToc, title: result.title, author: result.author, cover: result.cover });
                    }, 0);
                }).catch(function(err){
                    alert("EPUB 解析失败：" + (err && err.message ? err.message : err));
                });
                return;
            }
            epubToc = null;
            let fr = new FileReader();
            fr.onload = function(){
                currentFileBuffer = fr.result;
                // 自动识别编码（手动切换时沿用用户指定）
                let detected = detectEncoding(currentFileBuffer);
                let useCoder = forceCoder ? normCoder(fileCoder) : detected;
                fileCoder = useCoder;
                setCoderSelect(fileCoder);
                text = decodeWithCoder(currentFileBuffer, fileCoder);
                parseText(keepProgress); // 先刷新 UI，让用户立即能读
                if (forceCoder) showToast('已按「' + fileCoder + '」重新解码');
                let isLarge = file.size > FULL_TEXT_LIMIT;
                let bk = currentBookName;
                // 大体积写盘全部异步分阶：先写全文缓存，再单独延后写原始字节，
                // 避免同步一次写 6.7MB 全文 + 17MB base64 阻塞主线程导致卡死/崩溃
                setTimeout(function(){
                    try { addToShelf(text, { md5: md5, size: file.size, large: isLarge, toc: null }); } catch(e) {}
                    // 原始字节仅小书缓存（≤3MB），大书靠当前内存 currentFileBuffer 会话内自由切换
                    if (!isLarge && file.size <= RAW_BUFFER_LIMIT && bk === currentBookName && bookHasFull(bk)) {
                        setTimeout(function(){ try { setBookRaw(bk, currentFileBuffer); } catch(e) {} }, 0);
                    }
                }, 0);
            };
            fr.readAsArrayBuffer(file);
        }

        // ---------- EPUB 纯文本解析（原生 ZIP + DecompressionStream，无外部依赖） ----------
        function decodeUtf8(bytes) { return new TextDecoder('utf-8').decode(bytes); }
        async function inflateRaw(bytes) {
            if (typeof DecompressionStream === 'undefined') throw new Error("当前浏览器不支持 EPUB 解压，请升级浏览器");
            const ds = new DecompressionStream('deflate-raw');
            const stream = new Blob([bytes]).stream().pipeThrough(ds);
            return new Uint8Array(await new Response(stream).arrayBuffer());
        }
        // 解析 ZIP 中央目录，返回 { '路径': Uint8Array(压缩数据), _method }
        async function readZip(buffer) {
            const dv = new DataView(buffer);
            const u8 = new Uint8Array(buffer);
            // 从尾部找 EOCD (0x06054b50)
            let eocd = -1;
            for (let p = u8.length - 22; p >= Math.max(0, u8.length - 65557); p--) {
                if (dv.getUint32(p, true) === 0x06054b50) { eocd = p; break; }
            }
            if (eocd < 0) throw new Error("不是有效的 EPUB/ZIP 文件");
            const count = dv.getUint16(eocd + 10, true);
            let pos = dv.getUint32(eocd + 16, true); // central directory 起点
            const entries = {};
            for (let n = 0; n < count; n++) {
                if (dv.getUint32(pos, true) !== 0x02014b50) break;
                const method = dv.getUint16(pos + 10, true);
                const compSize = dv.getUint32(pos + 20, true);
                const nameLen = dv.getUint16(pos + 28, true);
                const extraLen = dv.getUint16(pos + 30, true);
                const commentLen = dv.getUint16(pos + 32, true);
                const localOff = dv.getUint32(pos + 42, true);
                const name = decodeUtf8(u8.subarray(pos + 46, pos + 46 + nameLen));
                // local file header: 30 字节 + nameLen + extraLen 之后是数据
                const lNameLen = dv.getUint16(localOff + 26, true);
                const lExtraLen = dv.getUint16(localOff + 28, true);
                const dataStart = localOff + 30 + lNameLen + lExtraLen;
                entries[name] = { method: method, data: u8.subarray(dataStart, dataStart + compSize) };
                pos += 46 + nameLen + extraLen + commentLen;
            }
            return entries;
        }
        async function entryText(entries, name) {
            let e = entries[name];
            if (!e) return "";
            let bytes = e.method === 0 ? e.data : await inflateRaw(e.data);
            return decodeUtf8(bytes);
        }
        function normalizeZipPath(base, href) {
            try { href = decodeURIComponent(href); } catch(_) {}
            href = href.split('#')[0].split('?')[0];
            if (/^[a-z]+:/i.test(href)) return href; // 绝对 URL，忽略
            let parts = (base + href).split('/');
            let out = [];
            for (let s of parts) {
                if (s === '' || s === '.') continue;
                if (s === '..') out.pop();
                else out.push(s);
            }
            return out.join('/');
        }
        function xhtmlToText(html) {
            let doc = new DOMParser().parseFromString(html, 'text/html');
            let body = doc.body;
            if (!body) return "";
            const BLOCK = /^(P|DIV|H[1-6]|LI|BR|TR|SECTION|ARTICLE|BLOCKQUOTE|PRE|TD)$/;
            let out = [];
            function walk(node) {
                // 文本节点内的换行/缩进多为 HTML 源码折行，压成空格；分段只由块级标签负责，
                // 避免章节标题「第2章<br/>仙人」被源码空白拆成两行
                if (node.nodeType === 3) { out.push((node.nodeValue || '').replace(/\s+/g, ' ')); return; }
                if (node.nodeType === 1) {
                    let tag = node.tagName;
                    // <br> 用于章节标题内换行（如「第2章<br/>仙人」），转为空格以免标题被拆成两行；
                    // 真正段落分隔由 <p>/<div>/<h1-6> 等块级标签负责
                    if (tag === 'BR') { out.push(' '); return; }
                    if (BLOCK.test(tag)) out.push('\n');
                    for (let c of node.childNodes) walk(c);
                    if (BLOCK.test(tag)) out.push('\n');
                }
            }
            walk(body);
            return out.join('').replace(/\r/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/\n[ \t]+\n/g, '\n\n').replace(/\n{3,}/g, '\n\n').trim();
        }
        async function loadEpub(file) {
            const buffer = await file.arrayBuffer();
            const entries = await readZip(buffer);
            // 1. container.xml -> OPF 路径
            const containerXml = await entryText(entries, 'META-INF/container.xml');
            const cDoc = new DOMParser().parseFromString(containerXml, 'application/xml');
            const rootfile = cDoc.getElementsByTagName('rootfile')[0];
            if (!rootfile) throw new Error("找不到 OPF 文件");
            const opfPath = rootfile.getAttribute('full-path');
            const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
            const opfXml = await entryText(entries, opfPath);
            const oDoc = new DOMParser().parseFromString(opfXml, 'application/xml');
            // 1.5 书名/作者元数据（OPF 常用 dc:title / dc:creator 带命名空间前缀，需按本地名匹配）
            let metaTitle = '', metaAuthor = '';
            let getByLocal = (local) => {
                if (oDoc.getElementsByTagNameNS) {
                    let ns = oDoc.getElementsByTagNameNS('*', local);
                    if (ns && ns.length) return ns[0];
                }
                return oDoc.getElementsByTagName('dc:' + local)[0] || oDoc.getElementsByTagName(local)[0];
            };
            let titleEl = getByLocal('title');
            if (titleEl) metaTitle = (titleEl.textContent || '').trim();
            for (let m of Array.from(oDoc.getElementsByTagName('meta'))) {
                let nm = (m.getAttribute('name') || '').toLowerCase();
                if (nm === 'author' || nm === 'dc:author') metaAuthor = (m.getAttribute('content') || '').trim();
            }
            let creatorEl = getByLocal('creator');
            if (!metaAuthor && creatorEl) metaAuthor = (creatorEl.textContent || '').trim();
            // 2. manifest: id -> {href, type, properties}
            const manifest = {};
            Array.from(oDoc.getElementsByTagName('item')).forEach(function(it){
                manifest[it.getAttribute('id')] = {
                    href: normalizeZipPath(opfDir, it.getAttribute('href') || ''),
                    type: (it.getAttribute('media-type') || ''),
                    properties: (it.getAttribute('properties') || '')
                };
            });
            // 3. spine 顺序
            const spine = [];
            Array.from(oDoc.getElementsByTagName('itemref')).forEach(function(ir){
                let m = manifest[ir.getAttribute('idref')];
                if (m && /html|xml/i.test(m.type)) spine.push(m.href);
            });
            if (spine.length === 0) {
                // 兜底：按目录顺序取所有 xhtml/html
                for (let k in manifest) if (/html/i.test(manifest[k].type)) spine.push(manifest[k].href);
            }
            // 4. 目录：优先 nav(xhtml) / ncx
            let toc = [];
            let ncxId = (oDoc.getElementsByTagName('spine')[0] || {}).getAttribute
                ? oDoc.getElementsByTagName('spine')[0].getAttribute('toc') : null;
            if (ncxId && manifest[ncxId]) {
                let ncxXml = await entryText(entries, manifest[ncxId].href);
                let nDoc = new DOMParser().parseFromString(ncxXml, 'application/xml');
                let navPoints = Array.from(nDoc.getElementsByTagName('navPoint'));
                navPoints.forEach(function(np){
                    let label = np.getElementsByTagName('text')[0];
                    let content = np.getElementsByTagName('content')[0];
                    let title = label ? label.textContent.trim() : '';
                    let src = content ? normalizeZipPath(opfDir, content.getAttribute('src') || '') : '';
                    if (title) toc.push({ title: title, src: src });
                });
            }
            if (toc.length === 0) {
                // EPUB3 nav
                let navItem = Object.values(manifest).find(m => /navigation|nav/i.test(m.type) || /nav\.xhtml$/i.test(m.href));
                if (navItem) {
                    let navHtml = await entryText(entries, navItem.href);
                    let d = new DOMParser().parseFromString(navHtml, 'text/html');
                    Array.from(d.querySelectorAll('nav a')).forEach(function(a){
                        let title = a.textContent.trim();
                        let src = normalizeZipPath(opfDir, a.getAttribute('href') || '');
                        if (title) toc.push({ title: title, src: src });
                    });
                }
            }
            // 5. 按 spine 提取纯文本，并记录每个章节起始字符偏移
            let parts = [];
            let chapterOffsets = [];
            let totalChars = 0;
            for (let href of spine) {
                let html = await entryText(entries, href);
                let txt = xhtmlToText(html);
                if (!txt) continue;
                chapterOffsets.push({ href: href, offset: totalChars });
                parts.push(txt);
                totalChars += txt.length + 2; // '\n\n'
            }
            let fullText = parts.join('\n\n');
            // 6. 把目录 src 映射到文本偏移
            let mappedToc = [];
            if (toc.length) {
                toc.forEach(function(t){
                    let key = t.src;
                    let ch = chapterOffsets.find(c => c.href === key);
                    if (!ch) {
                        // src 可能带 #fragment 或目录层级不同，按文件名匹配
                        let base = key.split('#')[0];
                        ch = chapterOffsets.find(c => c.href === base ||
                            c.href.split('/').pop() === base.split('/').pop());
                    }
                    if (ch) mappedToc.push({ offset: ch.offset, title: t.title });
                });
            }
            // 7. 提取封面图 -> base64 dataURL（优先 properties=cover-image，其次 meta name=cover，再次首张图片）
            let coverDataUrl = null;
            let coverEntry = Object.values(manifest).find(m => /cover-image/.test(m.properties));
            if (!coverEntry) {
                let coverMeta = Array.from(oDoc.getElementsByTagName('meta')).find(m => (m.getAttribute('name') || '').toLowerCase() === 'cover');
                if (coverMeta && manifest[coverMeta.getAttribute('content')]) coverEntry = manifest[coverMeta.getAttribute('content')];
            }
            if (!coverEntry) coverEntry = Object.values(manifest).find(m => /^image\//.test(m.type));
            if (coverEntry && entries[coverEntry.href]) {
                try {
                    const e = entries[coverEntry.href];
                    const bytes = e.method === 0 ? e.data : await inflateRaw(e.data);
                    coverDataUrl = bytesToDataUrl(bytes, coverEntry.type || 'image/jpeg');
                } catch(e) {}
            }
            return { text: fullText, toc: mappedToc.length ? mappedToc : null,
                     title: metaTitle, author: metaAuthor, cover: coverDataUrl };
        }
        // 字节数组 -> base64 dataURL
        function bytesToDataUrl(bytes, mime) {
            let bin = '';
            const CH = 0x8000;
            for (let i = 0; i < bytes.length; i += CH) {
                bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
            }
            return 'data:' + (mime || 'image/jpeg') + ';base64,' + btoa(bin);
        }

        // 标点规范化：半角引号成对替换为中文引号（“ ” / ‘ ’），半角冒号替换为全角冒号（：）
        function normalizePunct(s) {
            let dq = false, sq = false, res = '';
            for (let i = 0; i < s.length; i++) {
                let c = s[i];
                if (c === '"') { res += dq ? '”' : '“'; dq = !dq; }
                else if (c === "'") { res += sq ? '’' : '‘'; sq = !sq; }
                else if (c === ':') res += '：';
                else res += c;
            }
            return res;
        }
        // 正文智能清理：跳过空白/乱码行，合并被硬换行折断的同一段落，规范引号与冒号
        // 同时构建「原文偏移 -> 清理后偏移」映射（map[i] = 第 i 个原文段落起点在清理后文本中的偏移）
        function cleanRawText(raw) {
            raw = raw.replace(/\r/g, '');
            let paras = raw.split('\n');
            let out = [];
            let map = [];
            let origOff = 0, lastSegStart = 0;
            const HEAD = /^\s*(第[零〇一二三四五六七八九十百千万两0-9]+[章节回卷集部篇]|序章|楔子|前言|引子|自序|序言|后记|尾声|终章|番外|附录|外传|Chapter|CHAPTER|Part|PART)/;
            const END_PUNCT = /[。！？!?…"'”’』」）】]$/;
            for (let i = 0; i < paras.length; i++) {
                let line = paras[i];
                map.push({ orig: origOff, clean: lastSegStart }); // 该原文行起点 → 清理后偏移（合并行归入所在段起点）
                let p = line.replace(/^[\u3000 \t]+|[\u3000 \t]+$/g, '');
                if (p) {
                    // 乱码行：替换符(U+FFFD)或控制字符占比过高则跳过（字符扫描，避免正则+数组分配）
                    let bad = 0, limit = p.length * 0.3;
                    for (let ci = 0; ci < p.length; ci++) {
                        let cc = p.charCodeAt(ci);
                        if (cc === 0xFFFD || cc < 9 || (cc > 13 && cc < 32)) {
                            if (++bad > limit) break;
                        }
                    }
                    if (bad <= limit) {
                        let prev = out[out.length - 1];
                        // 合并上限：单段超过 800 字不再合并，避免误解码(如 big5 解 GBK)时句末标点缺失
                        // 导致全篇并成一行 O(n²) 卡死，也避免只剩 1 行而无法翻页(显示 END)
                        if (prev && prev.length < 800 && !END_PUNCT.test(prev) && !HEAD.test(p) && !HEAD.test(prev)) {
                            let join = (/[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(p)) ? ' ' : '';
                            out[out.length - 1] = prev + join + p;
                        } else {
                            if (out.length > 0) lastSegStart += out[out.length - 1].length + 1; // 上一段长 + '\n'
                            out.push(p);
                            map[map.length - 1].clean = lastSegStart;
                        }
                    }
                }
                origOff += line.length + 1;
            }
            cleanOffsetMap = map;
            return normalizePunct(out.join('\n'));
        }
        // 把原文字符偏移映射到清理后文本偏移（供 EPUB 目录定位）
        function origToCleanOffset(off) {
            let map = cleanOffsetMap;
            if (!map || map.length === 0) return off;
            let lo = 0, hi = map.length - 1, ans = 0;
            while (lo <= hi) {
                let mid = (lo + hi) >> 1;
                if (map[mid].orig <= off) { ans = mid; lo = mid + 1; }
                else hi = mid - 1;
            }
            return map[ans].clean;
        }
        // 智能清理结果缓存：text 未变时避免每次切开关/改行宽都全本清理
        function getCleanedText() {
            if (cleanCache.src === text && cleanCache.out !== null) return cleanCache.out;
            let out = cleanRawText(text);
            cleanCache = { src: text, out: out };
            return out;
        }
        // 正文内容指纹：从当前行起取一段连续正文（忽略空白/标点），用于跨清理开关/行宽/字号固定阅读位置
        function getAnchorFingerprint() {
            if (!bookmode || !cleanText) return '';
            let pos = (lineStarts && pointer < lineStarts.length) ? lineStarts[pointer] : 0;
            let start = pos, s = '';
            for (let k = start; k < cleanText.length && s.length < 32; k++) {
                let ch = cleanText[k];
                if (ch === '\n' || ch === '\r' || ch === ' ' || ch === '\u3000' || ch === '\t') continue;
                s += ch;
            }
            return s.length >= 6 ? s.slice(0, 24) : '';
        }
        // 在 cleanText 中忽略空白查找正文指纹，返回离 guess 最近的命中字符偏移（找不到返回 -1）
        // 取「离当前进度最近」而非「首个匹配」，避免重复段落导致定位漂移
        function findFingerprintOffset(clean, fp, guess) {
            if (!fp) return -1;
            let n = fp.length, matched = 0, startPos = -1, best = -1, bestDist = Infinity;
            let target = (typeof guess === 'number') ? guess : 0;
            for (let i = 0; i < clean.length; i++) {
                let c = clean[i];
                if (c === '\n' || c === '\r' || c === ' ' || c === '\u3000' || c === '\t') continue;
                if (matched === 0) startPos = i;
                if (c === fp[matched]) {
                    if (++matched === n) {
                        let d = Math.abs(startPos - target);
                        if (d < bestDist) { bestDist = d; best = startPos; }
                        matched = 0; startPos = -1;
                    }
                } else if (c === fp[0]) {
                    matched = 1; startPos = i;
                } else { matched = 0; startPos = -1; }
            }
            return best;
        }
        function parseText(keepProgress, anchor) {
            tocCache = null;
            if (speaking) stopSpeak();
            let fp = (typeof anchor === 'string') ? anchor : '';
            let anchorChar = (typeof anchor === 'number') ? anchor : undefined;
            let parsed = parseLines(smartClean ? getCleanedText() : text);
            lines = parsed.lines;
            lineStarts = parsed.starts;
            cleanText = parsed.clean;
            if (lines.length === 0) lines = ["Empty File"];

            if (keepProgress) {
                if (fp) {
                    // 用正文指纹定位：清理开关切换导致 cleanText 坐标系变化时仍停在同一段文字
                    // 以旧进度估算位置，取离它最近的指纹匹配，避免重复段落漂移
                    let guess = Math.round(progress * Math.max(0, cleanText.length - 1));
                    let off = findFingerprintOffset(cleanText, fp, guess);
                    pointer = off >= 0 ? offsetToLine(off) : Math.round(progress * (lines.length - 1));
                } else if (typeof anchorChar === 'number') {
                    pointer = offsetToLine(anchorChar);
                } else {
                    pointer = Math.round(progress * (lines.length - 1));
                }
            } else { pointer = 0; progress = 0; }
            // 同步百分比进度（供书架/滑条显示）
            if (lines.length > 1) progress = pointer / (lines.length - 1);

            if(pointer >= lines.length) pointer = lines.length - 1;
            if(pointer < 0) pointer = 0;
            // 重排后把显示游标对齐到 pointer 对应行的起点，清空翻页回退历史
            displayOffset = (lineStarts && pointer < lineStarts.length) ? lineStarts[pointer] : 0;
            displayStack = [];

            printLine();
        }

        // 从 text 的 from 偏移起按真实像素宽度 avail 切出一行：
        // - 段内硬换行（上一行未以句末标点结尾、非标题、非空行分段）→ 续接填满，消除右侧留白
        // - 正常换行（章节标题、句末标点结尾、空行分段）→ 保留换行
        // 返回 { str: 可见文本, end: 消费到的偏移 }
        function cutOneLine(text, from, avail) {
            ensureMeasureReady();
            let n = text.length, w = 0, j = from, buf = '';
            // 跳过行首缩进空白
            while (j < n && (text[j] === '\n' || text[j] === ' ' || text[j] === '\u3000' || text[j] === '\t')) j++;
            while (j < n) {
                let ch = text[j];
                if (ch === '\n') {
                    // 预看下一行起点（跳过缩进）
                    let p = j + 1;
                    while (p < n && (text[p] === ' ' || text[p] === '\u3000' || text[p] === '\t')) p++;
                    let nextIsHead = (p < n) && CUT_HEAD.test(text.slice(p, p + 40));
                    let isBlankLine = (p < n && text[p] === '\n');
                    let endsSentence = CUT_END_PUNCT.test(buf);
                    // 正常换行：当前行是标题 / 以句末标点结尾 / 下一行是标题 / 空行分段 / 到文末
                    if (CUT_HEAD.test(buf) || endsSentence || nextIsHead || isBlankLine || p >= n) {
                        j = p;
                        break;
                    }
                    // 段内硬换行：跳过换行与行首缩进，续接填满
                    j = p;
                    continue;
                }
                let cw = charPixelWidth(ch);
                if (w + cw > avail && buf.length > 0) break;
                buf += ch; w += cw; j++;
            }
            // 行尾紧随的换行/缩进一并消费，作为下一行起点
            while (j < n && (text[j] === '\n' || text[j] === ' ' || text[j] === '\u3000' || text[j] === '\t')) j++;
            return { str: buf, end: j };
        }

        // 返回 { lines, starts }：starts[i] 为第 i 行在 clean 文本中的起始字符偏移
        // 按真实像素宽度连续切行（忽略段内硬换行），每行填满容器内容区，杜绝截断与右侧留白
        function parseLines(text) {
            text = text.replace(/\r/g, "");
            ensureMeasureReady();
            let avail = contentAvailPx();
            let lines = [], starts = [], pos = 0, n = text.length;
            while (pos < n) {
                let r = cutOneLine(text, pos, avail);
                if (r.str.length > 0) { lines.push(r.str); starts.push(pos); }
                pos = r.end;
            }
            return { lines: lines, starts: starts, clean: text };
        }

        // 显示层按真实像素宽度从 cleanText 的 offset 起连续切出 count 行
        // 首行可用宽度 firstAvail 需扣除进度前缀，其余行满宽；每行精确填满容器内容区，不截断、不留白
        // 返回 { lines, end }：end 为实际消费到的字符偏移，供翻页精确衔接（不丢字、不重复）
        function cutDisplayLines(offset, count, firstAvail) {
            ensureMeasureReady();
            let out = [], pos = offset, n = cleanText.length, baseAvail = contentAvailPx();
            for (let k = 0; k < count; k++) {
                if (pos >= n) break;
                let avail = (k === 0) ? firstAvail : baseAvail;
                let r = cutOneLine(cleanText, pos, avail);
                out.push(r.str);
                pos = r.end;
            }
            return { lines: out, end: pos };
        }

        function nextLine() {
            // 按显示层实际切完的终点推进，保证下一页从上一页最后一个字之后接续（不丢字、不重复）
            if (displayEnd > displayOffset && displayEnd < cleanText.length) {
                displayStack.push(displayOffset);
                displayOffset = displayEnd;
            } else { clearTimer(); }
            printLine(); saveProgress();
        }
        // 回退一页起点：从 from 往前按显示规则重建分页，返回「from 所在页」的上一页起点。
        // 目录/书签跳转后 displayStack 被清空，用它在当前章节前逐页回退，而不是跳回全文开头。
        function prevDisplayOffset(from) {
            if (from <= 0) return 0;
            let avail = contentAvailPx();
            // 保守估算 maxLines+2 页最多容纳的字符数，确保 probe 落在 from 之前足够远
            let est = Math.ceil((maxLines + 2) * avail / Math.max(1, fontSizeVal * 0.4)) + 100;
            let probe = Math.max(0, from - est);
            let prev = probe, pos = probe, guard = 0;
            let firstAvail = Math.max(avail - textPixelWidth('100.0% | '), fontSizeVal * 4);
            while (pos < from && guard++ < 20000) {
                let next = cutDisplayLines(pos, maxLines, firstAvail);
                if (next.end <= pos) break;
                if (next.end >= from) return prev; // pos 所在页覆盖 from，prev 即上一页起点
                prev = pos;
                pos = next.end;
            }
            return prev;
        }
        function preLine() {
            if (displayStack.length > 0) {
                displayOffset = displayStack.pop();
            } else {
                displayOffset = prevDisplayOffset(displayOffset);
            }
            printLine(); saveProgress();
        }
        function onOff() {
            hide = !hide; if (hide && speaking) stopSpeak(); printLine(); clearTimer();
        }
        function startTimer(){
            if (speaking) stopSpeak();
            if(timer){clearInterval(timer)};
            timer = setInterval(nextLine, timerInterval);
            $('thief-book-timer').innerHTML = "⏳ 翻页中";
            $('thief-book-timer').classList.add('active');
        }
        function clearTimer(){
            if(timer){ clearInterval(timer); timer=null; }
            $('thief-book-timer').innerHTML = "⏱️ 自动翻页";
            $('thief-book-timer').classList.remove('active');
        }

        function printLine(multiLine) {
            let ui = [$('thief-book-leftCorner'), mouseShortcutEl];
            if (hide) {
                closeSettings();
                closeSubpage();
                ui.forEach(el => el.style.display = 'none');
                $('thief-book-searchbox').style.display = "none";
            } else {
                $('thief-book-leftCorner').style.display = "block";
                mouseShortcutEl.style.display = showMouseShortcuts ? 'flex' : 'none';
            }

            $('thief-book-lineBox').innerHTML = '';

            // 保证显示游标在合法范围内，并把 pointer 同步为显示起点对应的行（供进度/目录/书签/顶部栏定位）
            if (displayOffset >= cleanText.length) displayOffset = Math.max(0, cleanText.length - 1);
            if (displayOffset < 0) displayOffset = 0;
            pointer = offsetToLine(displayOffset);
            if(pointer >= lines.length) pointer = lines.length - 1;
            if(pointer < 0) pointer = 0;
            if (lines.length > 1) progress = pointer / (lines.length - 1);

            // 显示层按真实像素宽度连续切行：首行扣进度前缀宽，其余行满宽
            // 从 displayOffset 起算、记录实际终点 displayEnd，翻页按终点推进，杜绝丢字
            let currentPer = lines.length > 1 ? (pointer / (lines.length - 1)) * 100 : 0;
            let prefix = showLineProgress
                ? ((pointer >= lines.length - 1) ? 'End' : (currentPer.toFixed(1) + '%')) + ' | '
                : '';
            let firstAvail = Math.max(contentAvailPx() - textPixelWidth(prefix), fontSizeVal * 4);
            let res = cutDisplayLines(displayOffset, maxLines, firstAvail);
            displayEnd = res.end;
            let dispLines = res.lines;
            for (let k = 0; k < dispLines.length; k++) {
                createLine(dispLines[k], k === 0 ? prefix : '');
            }
            let pct = (lines.length > 1) ? (currentPer.toFixed(1) + '%') : '--';
            let totalChap = parseToc().length;
            $('thief-book-progressText').innerText = (bookmode ? (pct + (totalChap ? ' · 共 ' + totalChap + ' 章' : '')) : '--');
            updateTopBarMeta();

            function createLine(text, prefix) {
                let newLine = document.createElement('div');
                newLine.classList.add('thief-book-line');
                // 章节标题行（如「第2章 仙人」「第一卷 平庸少年」）自动加粗
                if (CUT_HEAD.test(text) && text.length <= 60 && !CUT_END_PUNCT.test(text)) {
                    newLine.classList.add('tb-chap-line');
                }
                newLine.innerText = prefix + text;
                $('thief-book-lineBox').append(newLine);
                return newLine;
            }
        }

        // 进度保存节流：内存中实时更新，写盘按 1.5s 节流，页面隐藏/关闭时强制落盘
        let progressSaveTimer = null;
        function flushProgress() {
            if (progressSaveTimer) { clearTimeout(progressSaveTimer); progressSaveTimer = null; }
            try {
                GM_setValue("thief-book-progress", progress);
                if (bookmode && currentBookName && shelf[currentBookName]) {
                    shelf[currentBookName].progress = progress;
                    shelf[currentBookName].lastRead = Date.now();
                    persistShelf();
                }
            } catch(e) {}
        }
        function saveProgress(){
            if(!bookmode || lines.length <= 1) return;
            let iProgress = pointer / (lines.length - 1);
            if(iProgress >= 0 && iProgress <= 1) {
                progress = iProgress;
                if (shelf[currentBookName]) shelf[currentBookName].progress = iProgress; // 内存实时同步
                if (!progressSaveTimer) progressSaveTimer = setTimeout(flushProgress, 1500);
            }
        }

        function t_search(stext, direction, from){
            if(!stext) return;
            let start = (direction === 'next') ? from + 1 : from - 1;
            if(direction === 'next'){
                 for(let i=start; i<lines.length; i++){
                     if(lines[i].includes(stext)) { gotoLine(i); return; }
                 }
            } else {
                 for(let i=start; i>=0; i--){
                     if(lines[i].includes(stext)) { gotoLine(i); return; }
                 }
            }
            alert("无结果");
        }

        function gotoLine(intLine){
            pointer = intLine;
            if (pointer >= lines.length) pointer = lines.length - 1;
            if (pointer < 0) pointer = 0;
            if(lines.length > 1) progress = pointer / (lines.length - 1);
            displayOffset = (lineStarts && pointer < lineStarts.length) ? lineStarts[pointer] : 0;
            displayStack = [];
            printLine();
            saveProgress();
        }

        // ---------- 阅读进度：当前章节 / 上下章 / 百分比·章节跳转 ----------
        let jumpByChapter = false; // false=按百分比, true=按章节
        function currentChapterIndex() {
            let items = parseToc();
            if (!items.length) return -1;
            let idx = 0;
            for (let i = 0; i < items.length; i++) {
                if (items[i].pos <= pointer) idx = i;
                else break;
            }
            return idx;
        }
        function gotoChapter(delta) {
            let items = parseToc();
            if (!items.length) return;
            let idx = currentChapterIndex() + delta;
            if (idx < 0 || idx >= items.length) return;
            gotoLine(items[idx].pos);
        }
        $('thief-book-barPrevChap').addEventListener('click', function(e){ e.stopPropagation(); gotoChapter(-1); });
        $('thief-book-barNextChap').addEventListener('click', function(e){ e.stopPropagation(); gotoChapter(1); });
        $('thief-book-barChap').addEventListener('click', function(e){ e.stopPropagation(); toggleTocPanel(); });
        function syncJumpModeUI() {
            let seg = $('thief-book-jumpSeg');
            for (let i = 0; i < seg.children.length; i++) {
                let b = seg.children[i];
                b.classList.toggle('active', (b.getAttribute('data-mode') === 'chap') === jumpByChapter);
            }
            $('thief-book-jumpUnit').textContent = jumpByChapter ? '章' : '%';
            $('thief-book-jumpInput').placeholder = jumpByChapter ? '章号' : '数值';
        }
        $('thief-book-jumpSeg').addEventListener('click', function(e){
            let btn = e.target.closest ? e.target.closest('.tb-seg-btn') : null;
            if (!btn) return;
            e.stopPropagation();
            jumpByChapter = btn.getAttribute('data-mode') === 'chap';
            syncJumpModeUI();
        });
        $('thief-book-jumpConfirm').addEventListener('click', function(e){
            e.stopPropagation();
            if (!bookmode || lines.length <= 1) return;
            let raw = $('thief-book-jumpInput').value.trim();
            let val = parseFloat(raw);
            if (isNaN(val)) { alert('请输入有效的数值'); return; }
            let target;
            if (jumpByChapter) {
                let items = parseToc();
                if (!items.length) { alert('本书未识别到章节'); return; }
                let idx = Math.round(val) - 1; // 章节按 1 起算
                if (idx < 0 || idx >= items.length) { alert('章节范围：1 ~ ' + items.length); return; }
                target = items[idx].pos;
            } else {
                if (val < 0 || val > 100) { alert('百分比范围：0 ~ 100'); return; }
                target = Math.round(val / 100 * (lines.length - 1));
            }
            gotoLine(target);
            $('thief-book-jumpInput').value = '';
        });

        // 用当前原始字节按指定编码重新解码（不重算 MD5/书架）
        // 重排与写盘异步分阶，避免同步写入大全文缓存导致页面卡死
        let redecoding = false;
        function redecodeCurrent(newCoder) {
            if (!currentFileBuffer) return false;
            if (redecoding) { setCoderSelect(fileCoder); return true; } // 切换进行中，忽略重复选择
            let prevCoder = fileCoder;
            let target = normCoder(newCoder);
            showToast('正在切换编码为 ' + target + '…');
            redecoding = true;
            // 先让浏览器渲染提示，再执行重解码与重排
            setTimeout(function(){
                let decoded, garbled = false;
                try {
                    decoded = decodeWithCoder(currentFileBuffer, target);
                    garbled = looksGarbled(decoded);
                } catch(e) {
                    redecoding = false;
                    showToast('编码切换失败：' + (e && e.message));
                    return;
                }
                // 解码为乱码：保持原编码，不污染全文缓存，明确告知用户
                if (garbled) {
                    fileCoder = prevCoder;
                    setCoderSelect(fileCoder);
                    redecoding = false;
                    showToast('「' + target + '」解码为乱码，已保持 ' + fileCoder);
                    return;
                }
                fileCoder = target;
                text = decoded;
                GM_setValue("thief-book-encoder", fileCoder);
                setCoderSelect(fileCoder);
                parseText(true);
                showToast('编码已强制切换为 ' + fileCoder);
                // 6MB+ 全文缓存延后写盘，不阻塞阅读刷新
                setTimeout(function(){
                    try {
                        if (bookmode && shelf[currentBookName]) {
                            shelf[currentBookName].coder = fileCoder;
                            setBookContent(currentBookName, text);
                            persistShelf();
                        }
                    } catch(e) {}
                    redecoding = false;
                }, 60);
            }, 0);
            return true;
        }
        let toastTimer = null;
        function showToast(msg) {
            let el = $('thief-book-toast');
            if (!el) return;
            el.textContent = msg;
            el.classList.add('tb-toast-show');
            if (toastTimer) clearTimeout(toastTimer);
            toastTimer = setTimeout(function(){ el.classList.remove('tb-toast-show'); }, 2200);
        }
        // 同步编码下拉框选中值，并按需补充非标准编码选项（如 utf-16le）
        function setCoderSelect(val) {
            let sel = $('thief-book-coderSelect');
            if (!sel) return;
            let c = normCoder(val || 'utf-8');
            if (!CODER_LIST.includes(c)) {
                let op = document.createElement('option');
                op.value = c; op.textContent = c;
                sel.appendChild(op);
            }
            sel.value = c;
            sel.disabled = /\.epub$/i.test(currentBookName);
        }
        // 下拉选择目标编码：直接切换到该编码（乱码则自动回退，不污染缓存）
        function applyCoder(target){
            target = normCoder(target);
            if (!target || target === normCoder(fileCoder)) return;
            if (/\.epub$/i.test(currentBookName)) {
                setCoderSelect(fileCoder);
                showToast('EPUB 为 UTF-8 文本，无需切换编码');
                return;
            }
            if (currentFileBuffer) {
                redecodeCurrent(target); // 内部已含乱码判定与回退、下拉同步
                return;
            }
            // 无内存原始字节（书架秒开 / 旧缓存书）
            if (!currentBookName) { setCoderSelect(fileCoder); showToast('请先打开一本书'); return; }
            let bk = currentBookName;
            // 先尝试异步恢复 gzip 原始字节，恢复后即可秒切，无需弹窗
            getBookRaw(bk).then(function(buf){
                if (currentBookName !== bk || !buf) return;
                currentFileBuffer = buf;
                redecodeCurrent(target);
            });
            // 确实没有 raw 的旧缓存书：提示重选原文件兜底
            setTimeout(function(){
                if (currentBookName !== bk || currentFileBuffer || pendingForceCoder) return;
                pendingForceCoder = target;
                showToast('未缓存原始字节，请在弹窗中重选原 .txt 以强制切换编码');
                $('thief-book-selectFile').click();
            }, 400);
        }

        // ---------- 失焦自动暂停 + 进度落盘兜底 ----------
        let pausedByBlur = false; // 记录失焦前是否处于翻页/朗读中，回到页面时恢复
        function onLostFocus() {
            flushProgress(); // 进度立即落盘
            if (!pauseOnBlur) return;
            if (timer || speaking) {
                pausedByBlur = true;
                if (timer) clearTimer();
                if (speaking) stopSpeak();
            }
        }
        function onGainFocus() {
            if (!pausedByBlur) return;
            pausedByBlur = false;
            if (hide) return;
            startTimer(); // 失焦前在翻页或朗读，回来统一以自动翻页恢复（避免突然出声）
        }
        document.addEventListener('visibilitychange', function(){
            if (document.hidden) onLostFocus(); else onGainFocus();
        });
        window.addEventListener('blur', onLostFocus);
        window.addEventListener('focus', onGainFocus);
        window.addEventListener('beforeunload', flushProgress);
    })();
})();