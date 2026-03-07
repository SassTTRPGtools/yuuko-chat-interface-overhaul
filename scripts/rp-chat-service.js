import { MODULE_ID } from "./config.js";

const SOCKET_CHANNEL = `module.${MODULE_ID}`;
const SOCKET_EVENT_SEND = "rp-text-send";
const RP_LOG_SETTING = "rpTextLog";
const RP_ONLY_MODE_SETTING = "rpTextOnlyMode";
const MAX_LOG_SIZE = 1000;
const ALLOWED_TAGS = new Set(["B", "I", "S", "STRONG", "EM", "U", "SPAN", "BR", "IMG"]);
const ALLOWED_IMG_CLASSES = new Set(["YCIO-inline-emote"]);

// Serialize world-setting writes to avoid read-modify-write races when multiple users send at once.
let rpAppendQueue = Promise.resolve();

function stripText(text) {
    const div = document.createElement("div");
    div.innerHTML = text || "";
    return (div.textContent || div.innerText || "").replace(/\s+/g, " ").trim();
}

function sanitizeInlineStyle(styleText) {
    if (!styleText) return "";

    const result = [];
    for (const rawPart of styleText.split(";")) {
        const part = rawPart.trim();
        if (!part) continue;

        const [rawProp, rawVal] = part.split(":");
        if (!rawProp || !rawVal) continue;

        const prop = rawProp.trim().toLowerCase();
        const val = rawVal.trim();

        if (prop === "color" && /^#[0-9a-f]{3,8}$/i.test(val)) {
            result.push(`color:${val}`);
        }
    }

    return result.join(";");
}

function sanitizeRpContent(text) {
    if (typeof text !== "string") return "";

    const template = document.createElement("template");
    template.innerHTML = text;

    const walk = (node) => {
        for (const child of Array.from(node.childNodes)) {
            if (child.nodeType === Node.ELEMENT_NODE) {
                const tag = child.tagName;
                if (!ALLOWED_TAGS.has(tag)) {
                    child.replaceWith(document.createTextNode(child.textContent || ""));
                    continue;
                }

                for (const attr of Array.from(child.attributes)) {
                    const name = attr.name.toLowerCase();
                    if (name.startsWith("on")) {
                        child.removeAttribute(attr.name);
                        continue;
                    }

                    if (tag === "SPAN" && name === "style") {
                        const safeStyle = sanitizeInlineStyle(attr.value);
                        if (safeStyle) child.setAttribute("style", safeStyle);
                        else child.removeAttribute("style");
                        continue;
                    }

                    if (tag === "IMG" && (name === "src" || name === "alt" || name === "class")) {
                        if (name === "class") {
                            const classes = attr.value.split(/\s+/).filter(c => ALLOWED_IMG_CLASSES.has(c));
                            if (classes.length) child.setAttribute("class", classes.join(" "));
                            else child.removeAttribute("class");
                        }
                        continue;
                    }

                    child.removeAttribute(attr.name);
                }

                walk(child);
            }
        }
    };

    walk(template.content);
    return template.innerHTML.trim();
}

export function isRpTextOnlyMode() {
    return !!game.settings.get(MODULE_ID, RP_ONLY_MODE_SETTING);
}

export function getRpTextLog() {
    return game.settings.get(MODULE_ID, RP_LOG_SETTING) || [];
}

export function getVisibleRpTextMessages(tabId, limit = 50) {
    const all = getRpTextLog();
    const visible = all.filter(m => m.tabId === tabId);
    return visible.slice(Math.max(0, visible.length - limit));
}

export async function clearRpTextLog() {
    if (!game.user.isGM) return;
    await game.settings.set(MODULE_ID, RP_LOG_SETTING, []);
}

async function appendRpTextMessage({ content, tabId, userId, userName, speakerName, avatarUrl }) {
    const safeHtml = sanitizeRpContent(content);
    const plain = stripText(safeHtml);
    if (!plain) return null;
    if (plain.startsWith("/")) return null;

    const log = getRpTextLog().slice();
    const message = {
        id: foundry.utils.randomID(),
        userId,
        userName,
        speakerName: speakerName || userName,
        avatarUrl: avatarUrl || "",
        tabId: tabId || "ooc",
        content: safeHtml,
        timestamp: Date.now()
    };

    log.push(message);
    const sliced = log.length > MAX_LOG_SIZE ? log.slice(log.length - MAX_LOG_SIZE) : log;
    await game.settings.set(MODULE_ID, RP_LOG_SETTING, sliced);
    return message;
}

function enqueueRpTextAppend(payload) {
    rpAppendQueue = rpAppendQueue
        .then(() => appendRpTextMessage(payload))
        .catch(err => {
            console.error("YCIO | RP 訊息佇列寫入錯誤:", err);
            throw err;
        });

    return rpAppendQueue;
}

export async function sendRpTextMessage({ content, tabId, speakerName, avatarUrl }) {
    const payload = {
        content,
        tabId,
        userId: game.user.id,
        userName: game.user.name,
        speakerName: speakerName || game.user.name,
        avatarUrl: avatarUrl || ""
    };

    if (game.user.isGM) {
        return enqueueRpTextAppend(payload);
    }

    const hasActiveGM = game.users.some(u => u.active && u.isGM);
    if (!hasActiveGM) {
        ui.notifications.warn("YCIO | 目前沒有在線 GM，無法接收 RP 訊息。", { permanent: false });
        return null;
    }

    game.socket.emit(SOCKET_CHANNEL, {
        type: SOCKET_EVENT_SEND,
        payload
    });
    return null;
}

export function initRpTextSocketBridge() {
    game.socket.on(SOCKET_CHANNEL, async data => {
        if (!game.user.isGM) return;
        if (!data || data.type !== SOCKET_EVENT_SEND) return;

        await enqueueRpTextAppend(data.payload || {});
    });
}
