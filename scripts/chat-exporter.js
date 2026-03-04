/**
 * scripts/chat-exporter.js
 * 負責處理 RP 聊天紀錄的導出、圖片 Base64 轉換與 HTML 檔案生成
 */

import { getRpTextLog, getVisibleRpTextMessages } from "./rp-chat-service.js";
import { MODULE_ID } from "./config.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * ============================================
 * 1. 導出設定視窗 (Dialog)
 * ============================================
 */
export class ChatExportDialog extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: "YCIO-export-dialog",
        tag: "form",
        window: { title: "YCIO.Exporter.Title", icon: "fas fa-file-export", resizable: true },
        position: { width: 400, height: "auto" },
        actions: {
            doExport: ChatExportDialog.onDoExport
        }
    };

    static PARTS = {
        form: { template: "modules/yuuko-chat-interface-overhaul/templates/export-dialog.hbs" }
    };

    async _prepareContext(_options) {
        // 從 RP 日誌中讀取所有存在的分頁 ID
        const rpLog = getRpTextLog();
        const tabIds = new Set();
        
        rpLog.forEach(message => {
            if (message.tabId) {
                tabIds.add(message.tabId);
            }
        });

        // 如果沒有訊息，至少保留 "ooc"
        if (tabIds.size === 0) {
            tabIds.add("ooc");
        }

        // 轉換為 UI 所需的格式
        const tabs = Array.from(tabIds).map(tabId => ({
            id: tabId,
            label: tabId === "ooc" 
                ? game.i18n.localize("YCIO.Exporter.OOCLabel") 
                : (game.scenes.get(tabId)?.navName || game.scenes.get(tabId)?.name || tabId),
            checked: true // 預設全選
        }));

        // 按 OOC 優先排序
        tabs.sort((a, b) => {
            if (a.id === "ooc") return -1;
            if (b.id === "ooc") return 1;
            return a.label.localeCompare(b.label);
        });

        return { tabs };
    }

    static async onDoExport(event, target) {
        // 取得表單資料
        const formData = new FormData(event.target.closest("form"));
        const selectedTabs = [];

        // 解析勾選的項目
        for (const [key, value] of formData.entries()) {
            if (value === "on") selectedTabs.push(key);
        }

        if (selectedTabs.length === 0) {
            ui.notifications.warn(game.i18n.localize("YCIO.Exporter.WarningNoSelection"));
            return;
        }

        // 關閉視窗並開始執行導出
        this.close();
        ui.notifications.info(game.i18n.localize("YCIO.Exporter.InfoPreparing"));

        const exporter = new ChatExporter();
        await exporter.generateAndDownload(selectedTabs);
    }
}

/**
 * ============================================
 * 2. 導出核心邏輯 (Exporter)
 * ============================================
 */
class ChatExporter {
    constructor() {
        this.cssContent = "";
    }

    /**
     * 主流程：生成並下載
     */
    async generateAndDownload(selectedTabs) {
        // 1. 讀取 CSS 內容
        try {
            ui.notifications.info(game.i18n.localize("YCIO.Exporter.InfoDownloadingCSS"));

            // Step A: 先抓全域所有 CSS (包含 Core, System 和其他模組)
            const globalCSS = await this._fetchGlobalCSS();

            // Step B: 強制單獨再抓一次 module.css，確保它的權重贏過前面抓到的任何東西
            let moduleCSS = "";
            try {
                const response = await fetch(`modules/${MODULE_ID}/styles/module.css`);
                if (response.ok) {
                    moduleCSS = await response.text();
                }
            } catch (err) {
                console.warn("[YCIO] 無法單獨讀取 module.css", err);
            }

            // Step C: 組合 (將 module.css 放在最後面)
            this.cssContent = globalCSS + "\n/* --- YCIO Module CSS Priority Override --- */\n" + moduleCSS;

        } catch (e) {
            console.error("無法讀取 CSS", e);
            this.cssContent = "";
        }

        // 2. 準備 HTML 結構
        const dateStr = new Date().toISOString().split("T")[0];
        let fullHtml = `
<!DOCTYPE html>
<html lang="zh-TW">
<head>
    <meta charset="UTF-8">
    <title>${game.i18n.localize("YCIO.Exporter.HtmlTitle")} - ${dateStr}</title>
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
    <link href="https://fonts.googleapis.com/css2?family=Signika:wght@300;400;600;700&display=swap" rel="stylesheet">
    <style>
        /* 重置基礎樣式，模擬 FVTT 環境 */
        body { margin: 0; padding: 0; background-color: #303030; font-family: "Signika", sans-serif; height: 100vh; overflow: hidden; }
        /* 嵌入抓取到的所有 CSS */
        ${this.cssContent}
        
        /* 導出專用樣式調整 */
        .YCIO-floating-chat-window { position: relative; height: 100%; width: 100%; top: 0; left: 0; border: none; }
        .export-nav { background: #222; padding: 10px; border-bottom: 1px solid #555; display: flex; gap: 5px; flex-shrink: 0;}
        .export-nav button { background: #444; color: #ccc; border: 1px solid #555; padding: 5px 10px; cursor: pointer; border-radius: 4px; }
        .export-nav button.active { background: #eee; color: #111; font-weight: bold; }
        .tab-content { display: none; flex: 1; overflow: hidden; height: 100%; }
        .tab-content.active { display: flex; flex-direction: column; }
        #custom-chat-log { flex: 1; overflow-y: auto; padding: 10px; }
    </style>
</head>
<body>
    <div class="YCIO-floating-chat-window">
        <div class="export-nav" id="nav-container">
            ${selectedTabs.map(tabId => {
            const label = tabId === "ooc" ? game.i18n.localize("YCIO.Exporter.OOCButton") : (game.scenes.get(tabId)?.navName || game.scenes.get(tabId)?.name || tabId);
            return `<button onclick="switchTab('${tabId}')" data-tab="${tabId}">${label}</button>`;
        }).join("")}
        </div>

        <div class="chat-content">
`;

        // 3. 遍歷分頁，生成訊息內容
        for (const tabId of selectedTabs) {
            const messagesHtml = await this._processMessagesForTab(tabId);
            fullHtml += `
            <div id="tab-${tabId}" class="tab-content">
                <ol id="custom-chat-log" class="chat-log">
                    ${messagesHtml}
                </ol>
            </div>`;
        }

        // 4. 結尾與腳本
        fullHtml += `
        </div>
    </div>
    <script>
        // 簡單的分頁切換邏輯
        function switchTab(tabId) {
            document.querySelectorAll('.tab-content').forEach(el => el.classList.remove('active'));
            document.querySelectorAll('.export-nav button').forEach(el => el.classList.remove('active'));
            
            const target = document.getElementById('tab-' + tabId);
            if (target) target.classList.add('active');
            
            const btn = document.querySelector('.export-nav button[data-tab="' + tabId + '"]');
            if (btn) btn.classList.add('active');
        }
        
        // 預設開啟第一個分頁
        const firstTab = "${selectedTabs[0]}";
        if (firstTab) switchTab(firstTab);
    </script>
</body>
</html>`;

        // 5. 觸發下載
        const blob = new Blob([fullHtml], { type: "text/html" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `chat-log-${dateStr}.html`;
        a.click();
        URL.revokeObjectURL(url);

        ui.notifications.info(game.i18n.localize("YCIO.Exporter.InfoComplete"));
    }

    /**
     * 處理單一分頁的 RP 訊息：撈取 -> 渲染 -> 圖片轉碼
     */
    async _processMessagesForTab(tabId) {
        // 1. 撈取該分頁的所有 RP 訊息
        const allRpMessages = getRpTextLog();
        const tabMessages = allRpMessages.filter(m => m.tabId === tabId);

        // 2. 建立一個暫存的容器來處理 DOM
        const container = document.createElement("div");

        // 3. 逐個渲染 RP 訊息
        for (const rpMessage of tabMessages) {
            const li = this._buildRPTextMessageElement(rpMessage);
            container.appendChild(li);
        }

        // 4. 將容器內的所有圖片轉為 Base64，使用 Promise.all 並行處理
        const images = Array.from(container.querySelectorAll("img"));
        await Promise.all(images.map(img => this._convertImageToBase64(img)));

        return container.innerHTML;
    }

    /**
     * 建立 RP 訊息的 DOM 元素（與 floating-chat.js 的邏輯相同）
     */
    _buildRPTextMessageElement(message) {
        const li = document.createElement("li");
        li.classList.add("message", "chat-message");
        li.dataset.messageId = message.id;

        // 只在有頭像 URL 時才渲染頭像欄位
        if (message.avatarUrl) {
            const avatarDiv = document.createElement("div");
            avatarDiv.classList.add("message-avatar");
            const img = document.createElement("img");
            img.src = message.avatarUrl;
            img.alt = message.speakerName || message.userName || "Avatar";
            avatarDiv.appendChild(img);
            li.appendChild(avatarDiv);
        }

        const bodyDiv = document.createElement("div");
        bodyDiv.classList.add("message-body");

        const header = document.createElement("header");
        header.classList.add("message-header");

        const sender = document.createElement("span");
        sender.classList.add("message-sender");
        sender.textContent = message.speakerName || message.userName || "Unknown";

        const timestamp = document.createElement("time");
        timestamp.classList.add("message-timestamp");
        timestamp.dateTime = new Date(message.timestamp).toISOString();
        timestamp.textContent = new Date(message.timestamp).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit"
        });

        header.appendChild(sender);
        header.appendChild(timestamp);

        const content = document.createElement("div");
        content.classList.add("message-content");
        content.innerHTML = message.content || "";

        bodyDiv.appendChild(header);
        bodyDiv.appendChild(content);
        li.appendChild(bodyDiv);
        return li;
    }

    /**
     * 將 img 標籤的 src 替換為 Base64
     */
    async _convertImageToBase64(imgElement) {
        const src = imgElement.src;
        // 略過已經是 base64 的圖片
        if (src.startsWith("data:")) return;

        try {
            // 建立一個 Image 物件來載入圖片
            const image = new Image();
            image.crossOrigin = "Anonymous"; // 嘗試處理跨域問題
            image.src = src;

            await new Promise((resolve, reject) => {
                image.onload = resolve;
                image.onerror = reject;
            });

            // 使用 Canvas 繪製並轉碼
            const canvas = document.createElement("canvas");
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const ctx = canvas.getContext("2d");
            ctx.drawImage(image, 0, 0);

            // 替換原本 DOM 的 src
            imgElement.src = canvas.toDataURL("image/png");
            // 移除 srcset 避免瀏覽器優先使用舊連結
            imgElement.removeAttribute("srcset");

        } catch (err) {
            console.warn(`[YCIO] 圖片轉碼失敗 (可能因跨域限制): ${src}`, err);
            // 失敗時保持原連結，不中斷流程
        }
    }

    /**
     * 抓取當前網頁所有載入的 CSS 內容
     */
    async _fetchGlobalCSS() {
        // 1. 抓取所有 <link rel="stylesheet"> 標籤
        const links = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));

        // 2. 異步並行下載所有 CSS 檔案內容
        const cssPromises = links.map(async (link) => {
            try {
                // 忽略非同源 (CORS) 的外部樣式，避免報錯 (通常 Google Fonts 等會擋)
                // 但 FVTT 本地的樣式 (系統、核心、模組) 都能抓到
                const response = await fetch(link.href);
                if (response.ok) {
                    return await response.text();
                }
            } catch (e) {
                console.warn(`[YCIO] 導出略過無法讀取的 CSS: ${link.href}`);
            }
            return "";
        });

        // 3. 等待全部下載完成並合併成一個大字串
        const allCss = await Promise.all(cssPromises);
        return allCss.join("\n");
    }
}