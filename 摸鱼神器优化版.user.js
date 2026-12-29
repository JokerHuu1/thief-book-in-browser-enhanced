// ==UserScript==
// @name                      摸鱼神器优化版
// @namespace                 No Space
// @version                   2.2.0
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
        let text = '请打开文件 (.txt / .epub)\nF1:唤醒/隐藏 | 悬浮1.2秒或点击左下角:设置';
        let lines = [];
        let lineLength = parseInt(GM_getValue("thief-book-linelength", 40));
        let pointer = 0;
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
        let fileCoder = GM_getValue("thief-book-encoder", "utf-8");
        let currentFileBuffer = null; // 当前打开文件的原始字节，用于自动识别/切换编码
        let currentBookName = "";
        let allBookmarks = GM_getValue("thief-book-manual-bookmarks", {});
        let opacityVal = parseFloat(GM_getValue("thief-book-opacity", 0.9));
        let floatOpacityVal = parseFloat(GM_getValue("thief-book-float-opacity", 0.55)); // 悬浮窗透明度
        let customColor = GM_getValue("thief-book-custom-color", "#2b2b2b");
        let fontSizeVal = parseInt(GM_getValue("thief-book-font-size-val", 12));
        let customFont = GM_getValue("thief-book-font-family", 'Arial, "Microsoft YaHei", sans-serif');
        // 文字底色
        let textBgEnabled = !!GM_getValue("thief-book-textbg-enabled", true);
        let textBgColor = GM_getValue("thief-book-textbg-color", "#e6e6e6");
        // 书架：{ [bookName]: { md5, size, large, progress, coder, lineLength, lastRead } }
        // 全文单独存 GM 键 "thief-book-content#<书名>"，与进度元数据分离，避免翻页时反复写入大文本
        // 混合模式：≤30MB 存全文可秒开；>30MB 只存 MD5 指纹+进度，打开时选文件校验续读
        const FULL_TEXT_LIMIT = 30 * 1024 * 1024; // 30MB
        let shelf = GM_getValue("thief-book-shelf", {});
        let pendingBookName = ""; // 从书架点击大书后，等待用户重选文件匹配
        let tocCache = null; // 目录解析缓存
        let lineStarts = []; // 每行在 cleanText 中的起始偏移
        let cleanText = "";  // 去掉 \r 的原始文本
        let epubToc = null;  // epub 自带目录 [{offset, title}]

        // ---------- 样式 ----------
        var newStyle = document.createElement("style");
        newStyle.innerHTML = '' +
            ':root {' +
            '  --thief-book-font-size: ' + fontSizeVal + 'px;' +
            '  --thief-book-font-color: ' + customColor + ';' +
            '  --thief-book-bg-color: ' + (textBgEnabled ? textBgColor : 'transparent') + ';' +
            '  --thief-book-font-family: ' + customFont + ';' +
            '  --thief-book-float-opacity: ' + floatOpacityVal + ';' +
            '}' +
            '.thief-book-line-box {' +
            '  position: fixed; left: 2px; bottom: 0px; z-index: 99998; pointer-events: none;' +
            '}' +
            '.thief-book-line {' +
            '  font-size: var(--thief-book-font-size);' +
            '  color: var(--thief-book-font-color);' +
            '  font-family: var(--thief-book-font-family);' +
            '  text-align: left;' +
            '  background-color: var(--thief-book-bg-color);' +
            '  height: 20px; line-height: 20px;' +
            '  padding-left: 5px; padding-right: 5px;' +
            '  border-radius: 3px;' +
            '  white-space: pre;' +
            '  transition: opacity 0.2s;' +
            '}' +
            '.thief-book-mouse-area {' +
            '  position: fixed; left: 0; bottom: 0; z-index: 99999; height: 40px; width: 320px;' +
            '}' +
            '.thief-book-settings-area.tb-settings-open {' +
            '  opacity: 1 !important; pointer-events: auto !important;' +
            '}' +
            '.thief-book-settings-area {' +
            '  position: fixed; left: 10px; bottom: 30px;' +
            '  width: 340px; box-sizing: border-box;' +
            '  transition: 0.3s;' +
            '  background: rgba(250,250,250,0.97);' +
            '  padding: 10px 12px;' +
            '  border-radius: 8px;' +
            '  box-shadow: 0 4px 16px rgba(0,0,0,0.18);' +
            '  opacity: 0; pointer-events: none;' +
            '  border: 1px solid #d8d8d8;' +
            '  font-family: -apple-system, "Microsoft YaHei", Arial, sans-serif;' +
            '  font-size: 12px; color: #333;' +
            '  user-select: none;' +
            '}' +
            '.tb-header {' +
            '  display: flex; align-items: center; justify-content: space-between;' +
            '  padding-bottom: 8px; margin-bottom: 6px; border-bottom: 1px solid #e5e5e5;' +
            '}' +
            '.tb-title { font-size: 13px; font-weight: 600; color: #222; }' +
            '.tb-bookname-bar {' +
            '  font-size: 12px; font-weight: 500; color: #555; background: #eef4fb;' +
            '  border-radius: 4px; padding: 5px 8px; margin-bottom: 8px;' +
            '  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;' +
            '}' +
            '.tb-header-right { display: flex; align-items: center; gap: 6px; }' +
            '.tb-coder-tag {' +
            '  font-size: 11px; color: #666; background: #eee; padding: 2px 6px; border-radius: 4px;' +
            '  cursor: pointer;' +
            '}' +
            '.tb-coder-tag:hover { background: #e0e0e0; color: #222; }' +
            '.tb-row {' +
            '  display: flex; align-items: center; gap: 8px;' +
            '  min-height: 30px; padding: 2px 0;' +
            '}' +
            '.tb-label {' +
            '  width: 56px; flex: 0 0 56px; font-size: 11px; color: #777; text-align: right;' +
            '}' +
            '.tb-val {' +
            '  min-width: 34px; text-align: right; font-size: 11px; color: #555;' +
            '  font-variant-numeric: tabular-nums;' +
            '}' +
            '.tb-slider { flex: 1; height: 6px; margin: 0; accent-color: #409eff; cursor: pointer; }' +
            '.tb-select {' +
            '  flex: 1; height: 24px; font-size: 11px; border: 1px solid #d0d0d0;' +
            '  border-radius: 4px; background: #fff; color: #333; padding: 0 4px; cursor: pointer;' +
            '}' +
            '.tb-color {' +
            '  width: 26px; height: 22px; border: 1px solid #bbb; border-radius: 4px;' +
            '  padding: 0; cursor: pointer; background: none; flex: 0 0 auto;' +
            '}' +
            '.tb-switch { position: relative; width: 34px; height: 19px; flex: 0 0 34px; cursor: pointer; }' +
            '.tb-switch input { opacity: 0; width: 0; height: 0; }' +
            '.tb-switch-track {' +
            '  position: absolute; inset: 0; background: #ccc; border-radius: 19px; transition: 0.2s;' +
            '}' +
            '.tb-switch-track:before {' +
            '  content: ""; position: absolute; width: 15px; height: 15px; left: 2px; top: 2px;' +
            '  background: #fff; border-radius: 50%; transition: 0.2s; box-shadow: 0 1px 2px rgba(0,0,0,0.2);' +
            '}' +
            '.tb-switch input:checked + .tb-switch-track { background: #409eff; }' +
            '.tb-switch input:checked + .tb-switch-track:before { transform: translateX(15px); }' +
            '.tb-btn {' +
            '  display: inline-flex; align-items: center; justify-content: center; gap: 4px;' +
            '  padding: 3px 9px; font-size: 11px; border: 1px solid #d0d0d0; border-radius: 4px;' +
            '  background: #fff; cursor: pointer; color: #333;' +
            '}' +
            '.tb-btn:hover { background: #f0f6ff; border-color: #409eff; color: #1677d2; }' +
            '.tb-btn-primary { background: #409eff; border-color: #409eff; color: #fff; }' +
            '.tb-btn-primary:hover { background: #2b8ae6; color: #fff; }' +
            '.tb-section-title {' +
            '  font-size: 10px; color: #999; margin: 8px 0 2px; padding-bottom: 2px;' +
            '  border-bottom: 1px dashed #e5e5e5; letter-spacing: 0.5px;' +
            '}' +
            '.tb-tools { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; padding-top: 4px; }' +
            '.tb-tool {' +
            '  padding: 5px 4px; font-size: 11px; border: 1px solid #ddd; border-radius: 4px;' +
            '  background: #fff; cursor: pointer; white-space: nowrap;' +
            '  text-align: center; box-sizing: border-box;' +
            '}' +
            '.tb-tool:hover { background: #f0f6ff; border-color: #409eff; }' +
            '.tb-tool.active { background: #e6f2ff; border-color: #409eff; color: #1677d2; }' +
            '.tb-hint { margin-top: 8px; font-size: 10px; color: #aaa; line-height: 1.5; }' +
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
            '  padding: 7px 10px !important; border-bottom: 1px solid #f0f0f0 !important;' +
            '  cursor: pointer !important; display: flex !important;' +
            '  justify-content: space-between !important; align-items: center !important; gap: 6px !important;' +
            '}' +
            '#thief-book-div .tb-item:hover { background: #f5f9ff !important; }' +
            '#thief-book-div .tb-item-main { min-width: 0 !important; flex: 1 !important; }' +
            '#thief-book-div .tb-item-name {' +
            '  font-weight: 500 !important; color: #222 !important; overflow: hidden !important;' +
            '  text-overflow: ellipsis !important; white-space: nowrap !important;' +
            '}' +
            '#thief-book-div .tb-item-sub { font-size: 10px !important; color: #999 !important; margin-top: 2px !important; }' +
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
            '        <span id="thief-book-currentcoder" class="tb-coder-tag" title="点击切换编码">utf-8</span>\n' +
            '      </span>\n' +
            '    </div>\n' +
            '    <div id="thief-book-bookname-bar" class="tb-bookname-bar" style="display:none"></div>\n' +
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
            '      <input id="thief-book-progressSlider" class="tb-slider" type="range" min="0" max="2" value="0">\n' +
            '      <span id="thief-book-progressText" class="tb-val">--</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">每行字数</span>\n' +
            '      <input id="thief-book-lineLengthSlider" class="tb-slider" type="range" min="5" max="150" value="' + lineLength + '">\n' +
            '      <span id="thief-book-lineLengthText" class="tb-val">' + lineLength + '</span>\n' +
            '    </div>\n' +
            '    <div class="tb-section-title">外观</div>\n' +
            '    <div class="tb-row">\n' +
            '      <span class="tb-label">文字颜色</span>\n' +
            '      <input type="color" id="thief-book-colorPicker" class="tb-color" value="' + customColor + '">\n' +
            '      <span id="thief-book-colorText" class="tb-val">' + customColor + '</span>\n' +
            '      <span style="flex:1"></span>\n' +
            '      <span class="tb-label" style="width:auto;flex:0 0 auto;">字号</span>\n' +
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
            '    <div class="tb-tools">\n' +
            '      <span id="thief-book-timer" class="tb-tool" title="自动翻页 (Enter)">⏱️ 自动翻页</span>\n' +
            '      <span id="thief-book-toc" class="tb-tool" title="自动解析并跳转章节目录">📑 目录</span>\n' +
            '      <span id="thief-book-search" class="tb-tool" title="查找文字">🔍 查找</span>\n' +
            '      <span id="thief-book-bookmark" class="tb-tool" title="左键查看书签，右键添加">🔖 书签</span>\n' +
            '      <span id="thief-book-showMouseShortcuts" class="tb-tool" title="开关悬浮快捷键小窗">🎮 悬浮窗</span>\n' +
            '      <span id="thief-book-speak" class="tb-tool" title="语音朗读 (浏览器朗读当前行起的内容)">🔊 朗读</span>\n' +
            '    </div>\n' +
            '    <div class="tb-row" id="thief-book-speakRateRow" style="display:none">\n' +
            '      <span class="tb-label">朗读语速</span>\n' +
            '      <input id="thief-book-speakRateSlider" class="tb-slider" type="range" min="0.5" max="2" step="0.1" value="' + speakRateVal + '">\n' +
            '      <span id="thief-book-speakRateText" class="tb-val">' + speakRateVal.toFixed(1) + 'x</span>\n' +
            '    </div>\n' +
            '    <div class="tb-hint">F1 显隐 · , / . 上/下一行 · Enter 自动翻页 · Alt+B 加书签 · 悬浮1.2秒或点击左下角打开设置</div>\n' +
            '  </div>\n' +
            '  <div id="thief-book-lineBox" class="thief-book-line-box"></div>\n' +
            '</div>\n' +
            '<div id="thief-book-shelf-panel" class="thief-book-panel"></div>\n' +
            '<div id="thief-book-bookmark-panel" class="thief-book-panel"></div>\n' +
            '<div id="thief-book-toc-panel" class="thief-book-panel"></div>\n' +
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
        // 弹窗叉号用事件委托，避免 innerHTML 重建导致监听器丢失
        ['thief-book-shelf-panel', 'thief-book-bookmark-panel', 'thief-book-toc-panel'].forEach(function(pid){
            let p = $(pid);
            if (!p) return;
            p.addEventListener('click', function(e){
                let closeEl = e.target.closest ? e.target.closest('[data-close]') : null;
                if (closeEl) { e.stopPropagation(); setPanelOpen(p, false); }
            });
        });
        // 面板触发：鼠标停在左下角文字区 1.2 秒，或点击左下角，均可弹出
        const SETTINGS_HOVER_DELAY = 1200;
        let settingsHoverTimer = null;
        let leftCornerEl = $('thief-book-leftCorner');
        let settingsEl = $('thief-book-settings');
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

        // 书名号显示当前书名（从文件名提取，去掉扩展名）
        function prettyBookTitle(name) {
            if (!name) return '';
            let base = name.replace(/\.(txt|epub)$/i, '');
            // 已有书名号的直接保留《...》部分
            let m = base.match(/《([^》]+)》/);
            if (m) return '《' + m[1] + '》';
            return '《' + base + '》';
        }
        function updateBookTitleBar(name) {
            let bar = $('thief-book-bookname-bar');
            if (!bar) return;
            if (name) { bar.textContent = prettyBookTitle(name); bar.style.display = 'block'; }
            else { bar.textContent = ''; bar.style.display = 'none'; }
        }
        updateBookTitleBar(currentBookName);

        fileCoder = normCoder(fileCoder);
        $('thief-book-currentcoder').innerText = fileCoder;
        // 点击编码标签：立即轮换候选编码（无弹窗）
        $('thief-book-currentcoder').addEventListener('click', function(){ tryFileCoder(); });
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
        $('thief-book-increaseFontsize').addEventListener('click', function(){
            fontSizeVal = Math.min(60, fontSizeVal + 1);
            document.documentElement.style.setProperty("--thief-book-font-size", fontSizeVal + "px");
            $('thief-book-fontSizeText').innerText = fontSizeVal;
            GM_setValue("thief-book-font-size-val", fontSizeVal);
        });
        $('thief-book-decreaseFontsize').addEventListener('click', function(){
            fontSizeVal = Math.max(6, fontSizeVal - 1);
            document.documentElement.style.setProperty("--thief-book-font-size", fontSizeVal + "px");
            $('thief-book-fontSizeText').innerText = fontSizeVal;
            GM_setValue("thief-book-font-size-val", fontSizeVal);
        });
        $('thief-book-lineLengthSlider').addEventListener('input', function(){
            lineLength = parseInt(this.value);
            $('thief-book-lineLengthText').innerText = lineLength;
            GM_setValue("thief-book-linelength", lineLength);
            if (bookmode) {
                saveShelfField('lineLength', lineLength);
            }
            // 记录当前行的字符偏移锚点，重排后定位到同一段文字
            let anchor = (lineStarts && pointer < lineStarts.length) ? lineStarts[pointer] : undefined;
            parseText(true, anchor);
        });

        function applyOpacity(val) {
            $('thief-book-lineBox').style.opacity = val;
        }
        function applyTextBg() {
            document.documentElement.style.setProperty("--thief-book-bg-color", textBgEnabled ? textBgColor : 'transparent');
        }

        // ---------- 打开/进度控件 ----------
        $('thief-book-selectFile').addEventListener('change', function(){ initBook(); });

        $('thief-book-progressSlider').addEventListener('input', function(){
            if(!bookmode) return;
            pointer = parseInt(this.value);
            if(lines.length > 1) progress = pointer / (lines.length - 1);
            printLine(true);
            saveProgress();
        });
        $('thief-book-progressSlider').addEventListener('mousedown', function(){
            if(!bookmode) return;
            pointer = parseInt(this.value);
            printLine(true);
        });
        $('thief-book-progressSlider').addEventListener('mouseup', function(){
            if(!bookmode) return;
            pointer = parseInt(this.value);
            if(lines.length > 1) progress = pointer / (lines.length - 1);
            printLine();
            saveProgress();
        });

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
        function speakCurrentLine() {
            if (!speaking) return;
            if (hide || pointer >= lines.length) { stopSpeak(); return; }
            let content = (lines[pointer] || '').replace(/^[　\s]+|[　\s]+$/g, '');
            if (!content) { // 空行直接翻过去
                if (pointer < lines.length - 1) { nextLine(); speakCurrentLine(); }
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
                if (pointer < lines.length - 1) { nextLine(); speakCurrentLine(); }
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
        }
        // 更新书架中当前书的某个字段（不重复存全文）
        function saveShelfField(field, value) {
            if(!bookmode || !currentBookName || !shelf[currentBookName]) return;
            shelf[currentBookName][field] = value;
            shelf[currentBookName].lastRead = Date.now();
            persistShelf();
        }
        function removeFromShelf(name) {
            delete shelf[name];
            try { GM_deleteValue(contentKey(name)); } catch(e) {}
            delBookCover(name);
            persistShelf();
            updateShelfCount();
            renderShelf();
        }
        function applyShelfEntry(name, entry) {
            currentBookName = name;
            updateBookTitleBar(name);
            text = getBookContent(name);
            epubToc = entry.toc || null;
            fileCoder = normCoder(entry.coder || fileCoder);
            lineLength = entry.lineLength || lineLength;
            progress = entry.progress || 0;
            $('thief-book-currentcoder').innerText = fileCoder;
            $('thief-book-lineLengthSlider').value = lineLength;
            $('thief-book-lineLengthText').innerText = lineLength;
            bookmode = true;
            document.getElementById('thief-book-settings').classList.add('thief-book-semi-hide');
            parseText(true);
            hide = false;
            printLine();
            setPanelOpen($('thief-book-shelf-panel'), false);
        }
        function openFromShelf(name) {
            let entry = shelf[name];
            if(!entry) return;
            setPanelOpen($('thief-book-shelf-panel'), false);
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
        function toggleShelfPanel() {
            let panel = $('thief-book-shelf-panel');
            if(isPanelOpen(panel)) {
                setPanelOpen(panel, false);
            } else {
                setPanelOpen($('thief-book-bookmark-panel'), false);
                setPanelOpen($('thief-book-toc-panel'), false);
                renderShelf();
                setPanelOpen(panel, true);
            }
        }
        function renderShelf() {
            let panel = $('thief-book-shelf-panel');
            panel.innerHTML = '<div class="tb-panel-title"><span>📚 我的书架</span><span class="tb-panel-close" data-close="1">✕</span></div>';

            let names = Object.keys(shelf).sort((a,b) => (shelf[b].lastRead||0) - (shelf[a].lastRead||0));
            if(names.length === 0) {
                panel.innerHTML += '<div class="tb-empty">书架还是空的<br>打开一本 .txt 小说会自动加入这里</div>';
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
        function toggleBookmarkPanel() {
            let panel = $('thief-book-bookmark-panel');
            if(isPanelOpen(panel)) {
                setPanelOpen(panel, false);
            } else {
                setPanelOpen($('thief-book-shelf-panel'), false);
                setPanelOpen($('thief-book-toc-panel'), false);
                renderBookmarks();
                setPanelOpen(panel, true);
            }
        }
        function curCharOffset() {
            return (lineStarts && pointer < lineStarts.length) ? lineStarts[pointer] : 0;
        }
        function addBookmark() {
            if(!bookmode || !currentBookName) { alert("请先打开一本书"); return; }
            let bms = allBookmarks[currentBookName] || [];
            let preview = lines[pointer] ? lines[pointer].substring(0, 20) : "Empty";
            bms.push({ pos: pointer, char: curCharOffset(), text: preview + "...", time: new Date().toLocaleTimeString() });
            allBookmarks[currentBookName] = bms;
            GM_setValue("thief-book-manual-bookmarks", allBookmarks);
            alert("书签已添加: " + preview);
        }
        function removeBookmark(index) {
            if(!bookmode) return;
            let bms = allBookmarks[currentBookName];
            if(bms) {
                bms.splice(index, 1);
                allBookmarks[currentBookName] = bms;
                GM_setValue("thief-book-manual-bookmarks", allBookmarks);
                renderBookmarks();
            }
        }
        function renderBookmarks() {
            let panel = $('thief-book-bookmark-panel');
            panel.innerHTML = '<div class="tb-panel-title"><span>🔖 书签列表</span><span class="tb-panel-close" data-close="1">✕</span></div>';

            let bms = allBookmarks[currentBookName];
            if(!bms || bms.length === 0) {
                panel.innerHTML += '<div class="tb-empty">暂无书签<br>右键点击「书签」按钮添加</div>';
                return;
            }
            bms.forEach((bm, index) => {
                let div = document.createElement('div');
                div.className = 'tb-item';
                div.innerHTML =
                    '<div class="tb-item-main">' +
                    '  <div class="tb-item-name"></div>' +
                    '  <div class="tb-item-sub">[' + bm.time + ']</div>' +
                    '</div>' +
                    '<span class="tb-item-del" title="删除书签">×</span>';
                div.querySelector('.tb-item-name').textContent = bm.text;
                div.addEventListener('click', function(e){
                    if(e.target.classList.contains('tb-item-del')) {
                        removeBookmark(index);
                    } else {
                        gotoBookmark(bm);
                        setPanelOpen(panel, false);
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
            let preview = lines[pointer] ? lines[pointer].trim().substring(0, 20) : "Empty";
            bms.push({ pos: pointer, char: curCharOffset(), text: preview + "...", time: new Date().toLocaleTimeString() });
            allBookmarks[currentBookName] = bms;
            GM_setValue("thief-book-manual-bookmarks", allBookmarks);
            alert("🔖 书签已添加: " + preview);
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
                epubToc.forEach(function(e){
                    items.push({ pos: Math.min(lines.length - 1, offsetToLine(e.offset)), title: e.title });
                });
            } else {
                const NUM = '[零〇一二三四五六七八九十百千万两0-9]+';
                // 强特征：明确的章节标记，仅需排除句读标点/对话
                const STRONG = [
                    new RegExp('^\\s*[【\\[「『]?第' + NUM + '[章节回卷集部篇][】\\]」』]?'),
                    /^\s*(序章|楔子|前言|引子|自序|序言|后记|尾声|终章|番外|附录|外传|终曲|幕间)/,
                    /^\s*(Chapter|CHAPTER|Part|PART|Section|SECTION)\s+[0-9IVXLCDM]+\b/i
                ];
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
                    let isStrong = t.length <= 50 && !PUNCT.test(t) && STRONG.some(pt => pt.test(t));
                    let isWeak = t.length <= 24 && !PUNCT.test(t) && !PROSE.test(t) && WEAK.test(t);
                    if (isStrong || isWeak) {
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
        function toggleTocPanel() {
            let panel = $('thief-book-toc-panel');
            if (isPanelOpen(panel)) {
                setPanelOpen(panel, false);
            } else {
                setPanelOpen($('thief-book-shelf-panel'), false);
                setPanelOpen($('thief-book-bookmark-panel'), false);
                renderToc();
                setPanelOpen(panel, true);
            }
        }
        function renderToc() {
            let panel = $('thief-book-toc-panel');
            let items = parseToc();
            panel.innerHTML = '<div class="tb-panel-title"><span>📑 章节目录' +
                (items.length ? '（' + items.length + ' 章）' : '') +
                '</span><span class="tb-panel-close" data-close="1">✕</span></div>';
            if (!bookmode) {
                panel.innerHTML += '<div class="tb-empty">请先打开一本小说<br>将自动识别章节目录</div>';
                return;
            }
            if (items.length === 0) {
                panel.innerHTML += '<div class="tb-empty">未识别到章节标题<br>支持「第X章/回/节」「序章」「Chapter N」等格式<br>EPUB 会自动读取自带目录</div>';
                return;
            }
            items.forEach(function(it){
                let div = document.createElement('div');
                div.className = 'tb-item';
                div.title = '跳转到：' + it.title;
                div.innerHTML = '<div class="tb-item-main"><div class="tb-item-name"></div></div>';
                div.querySelector('.tb-item-name').textContent = it.title;
                if (it.pos === pointer) div.style.background = '#e6f2ff';
                div.addEventListener('click', function(){
                    gotoLine(it.pos);
                    setPanelOpen(panel, false);
                });
                panel.appendChild(div);
            });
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
                ['thief-book-shelf-panel','thief-book-bookmark-panel','thief-book-toc-panel'].forEach(id => setPanelOpen($(id), false));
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
                    // 编码以打开时的内容自动识别为准；书架记录仅作初始显示
                    if (forceCoder && entry.coder) fileCoder = entry.coder;
                    if (entry.lineLength) lineLength = entry.lineLength;
                } else if (GM_getValue("thief-book-bookname", "") === currentBookName) {
                    progress = parseFloat(GM_getValue("thief-book-progress", 0));
                    keepProgress = true;
                } else {
                    progress = 0;
                }
                $('thief-book-currentcoder').innerText = fileCoder;
                $('thief-book-lineLengthSlider').value = lineLength;
                $('thief-book-lineLengthText').innerText = lineLength;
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
        const CODER_LIST = ['utf-8', 'gb18030', 'big5'];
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

        function loadTxt(file, keepProgress, md5, forceCoder) {
            let isEpub = /\.epub$/i.test(file.name);
            if (isEpub) {
                loadEpub(file).then(function(result){
                    text = result.text;
                    epubToc = result.toc || null;
                    currentFileBuffer = null;
                    parseText(keepProgress);
                    addToShelf(text, { md5: md5, size: file.size, large: file.size > FULL_TEXT_LIMIT,
                        toc: epubToc, title: result.title, author: result.author, cover: result.cover });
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
                $('thief-book-currentcoder').innerText = fileCoder;
                text = decodeWithCoder(currentFileBuffer, fileCoder);
                parseText(keepProgress);
                addToShelf(text, { md5: md5, size: file.size, large: file.size > FULL_TEXT_LIMIT, toc: null });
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
                if (node.nodeType === 3) { out.push(node.nodeValue); return; }
                if (node.nodeType === 1) {
                    let tag = node.tagName;
                    if (BLOCK.test(tag)) out.push('\n');
                    for (let c of node.childNodes) walk(c);
                    if (BLOCK.test(tag) && tag !== 'BR') out.push('\n');
                }
            }
            walk(body);
            return out.join('').replace(/[ \t\u00a0]+/g, ' ').replace(/\n[ \t]+\n/g, '\n\n').replace(/\n{3,}/g, '\n\n').trim();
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
            // 1.5 书名/作者元数据
            let metaTitle = '', metaAuthor = '';
            let titleEl = oDoc.getElementsByTagName('title')[0];
            if (titleEl) metaTitle = (titleEl.textContent || '').trim();
            for (let m of Array.from(oDoc.getElementsByTagName('meta'))) {
                let nm = (m.getAttribute('name') || '').toLowerCase();
                if (nm === 'author' || nm === 'dc:author') metaAuthor = (m.getAttribute('content') || '').trim();
            }
            let creatorEl = oDoc.getElementsByTagName('creator')[0];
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

        function parseText(keepProgress, anchorChar) {
            tocCache = null;
            if (speaking) stopSpeak();
            let parsed = parseLines(text);
            lines = parsed.lines;
            lineStarts = parsed.starts;
            cleanText = parsed.clean;
            if (lines.length === 0) lines = ["Empty File"];

            if (keepProgress) {
                if (typeof anchorChar === 'number') {
                    // 用字符偏移锚点定位，行宽变化时仍停在同一段文字
                    pointer = offsetToLine(anchorChar);
                } else {
                    pointer = Math.round(progress * (lines.length - 1));
                }
            } else { pointer = 0; progress = 0; }
            // 同步百分比进度（供书架/滑条显示）
            if (lines.length > 1) progress = pointer / (lines.length - 1);

            if(pointer >= lines.length) pointer = lines.length - 1;
            if(pointer < 0) pointer = 0;

            let slider = $('thief-book-progressSlider');
            slider.min = 0;
            slider.max = Math.max(0, lines.length - 1);
            printLine();
        }

        // 返回 { lines, starts }：starts[i] 为第 i 行在 clean 文本中的起始字符偏移
        function parseLines(text) {
            text = text.replace(/\r/g, "");
            let i = 0, j = 0, lines = [], starts = [], tmpline = "";
            while (j < text.length) {
                if (j - i > lineLength || text[j] === '\n') {
                    // 自动去除首行缩进（行首全角/半角空格、制表符），保留末换行符
                    tmpline = text.slice(i, j+1).replace(/^[\u3000 \t]+/, '');
                    if(tmpline.replace(/\n$/,'').length<=3){
                        if(lines.length > 0) {
                            lines[lines.length - 1] = lines[lines.length - 1] + tmpline;
                        } else { lines.push(tmpline); starts.push(i); }
                    }else{ lines.push(tmpline); starts.push(i); }
                    i = ++j; continue;
                }
                j++;
            }
            if (j > i) { lines.push(text.slice(i, j).replace(/^[\u3000 \t]+/, '')); starts.push(i); }
            return { lines: lines, starts: starts, clean: text };
        }

        function nextLine() {
            if (pointer < lines.length - 1) {
                pointer++;
                if(lines.length > 1) progress = pointer / (lines.length - 1);
            } else{ clearTimer(); }
            printLine(); saveProgress();
        }
        function preLine() {
            if (pointer > 0) {
                pointer--;
                if(lines.length > 1) progress = pointer / (lines.length - 1);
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
                ui.forEach(el => el.style.display = 'none');
                $('thief-book-searchbox').style.display = "none";
                setPanelOpen($('thief-book-bookmark-panel'), false);
                setPanelOpen($('thief-book-shelf-panel'), false);
                setPanelOpen($('thief-book-toc-panel'), false);
            } else {
                $('thief-book-leftCorner').style.display = "block";
                mouseShortcutEl.style.display = showMouseShortcuts ? 'flex' : 'none';
            }

            $('thief-book-lineBox').innerHTML = '';

            if(pointer >= lines.length) pointer = lines.length - 1;
            if(pointer < 0) pointer = 0;

            createLine(pointer);
            $('thief-book-progressSlider').value = pointer;
            $('thief-book-progressText').innerText = (lines.length > 1) ? Math.round(pointer / (lines.length - 1) * 100) + '%' : '--';

            function createLine(i) {
                let newLine = document.createElement('div');
                newLine.classList.add('thief-book-line');

                let line = lines[i];
                if(typeof line === 'undefined') line = "Wait...";

                if (line.length < lineLength) line += '　'.repeat(lineLength - line.length);

                let currentPer = 0;
                if(lines.length > 1) {
                    currentPer = (pointer / (lines.length - 1)) * 100;
                }

                let progText = (pointer === lines.length - 1) ? 'End' : (currentPer.toFixed(1) + '%');
                newLine.innerText = progText + ' | ' + line;
                $('thief-book-lineBox').append(newLine);
            }
        }

        function saveProgress(){
            if(!bookmode || lines.length <= 1) return;
            let iProgress = pointer / (lines.length - 1);
            if(iProgress >= 0 && iProgress <= 1) {
                progress = iProgress;
                GM_setValue("thief-book-progress", iProgress);
                saveShelfField('progress', iProgress);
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
            if(lines.length > 1) progress = pointer / (lines.length - 1);
            printLine();
            saveProgress();
        }

        // 用当前原始字节按指定编码重新解码（不重算 MD5/书架）
        function redecodeCurrent(newCoder) {
            if (!currentFileBuffer) return false;
            fileCoder = normCoder(newCoder);
            GM_setValue("thief-book-encoder", fileCoder);
            $('thief-book-currentcoder').innerText = fileCoder;
            text = decodeWithCoder(currentFileBuffer, fileCoder);
            parseText(true);
            if (bookmode && shelf[currentBookName]) saveShelfField('coder', fileCoder);
            return true;
        }
        // 点击编码标签：在候选编码间立即轮换（无弹窗）
        function tryFileCoder(){
            let i = CODER_LIST.indexOf(normCoder(fileCoder)) + 1;
            if (i >= CODER_LIST.length) i = 0;
            redecodeCurrent(CODER_LIST[i]);
        }
    })();
})();
