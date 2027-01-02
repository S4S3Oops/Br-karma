// ==UserScript==
// @name         Task Cycle Helper (PR.Social + IG v1.9.9-smart)
// @namespace    local.task.cycle.helper
// @version      1.9.9-smart
// @description  Movable HUD, Script/PiP inside menu, adaptive telemetry + Idea drawer
// @match        *://*.pr.social/*
// @match        *://*.instagram.com/*
// @grant        GM_setClipboard
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-start
// ==/UserScript==

(function () {
    "use strict";

    if (window.__taskCycleHelperLoaded) return;
    window.__taskCycleHelperLoaded = true;

    const STATE_KEY = "task_cycle_state_v1";
    const HANDOFF_KEY = "task_cycle_ig_handoff_v1";
    const ACTIVE_TASK_KEY = "task_cycle_active_task_v1";
    const IG_HUD_POS_KEY = "task_cycle_ig_hud_pos_v1";
    const PR_HUD_POS_KEY = "task_cycle_pr_hud_pos_v1";
    const TELE_KEY = "task_cycle_telemetry_v1";

    const CFG = {
        rowText: "follow on instagram",
        likeRowText: "like on instagram",
        startText: "start",
        tryAgainText: "try again",
        takenText: "all places are taken",
        noConnectionText: "no connection",
        rateLimitText: "a break to keep your accounts safe",
        noTasksText: "no tasks on instagram right now",
        tasksNavText: "tasks",
        inProgressText: "task in progress",
        inProgressModalText: "you have another task in progress",
        continueLabels: ["open that task", "continue"],
        checkLabels: ["check my like", "check like", "check my follow", "check follow", "verify"],
        cancelTaskText: "cancel task",
        confirmCancelText: "yes, cancel it",
        nextText: "next task",
        linkHost: "instagram.com",

        actionGapMs: 450,
        verifyTimeoutMs: 1200,
        beforeCheckDelayMs: 800,
        beforeNextDelayMs: 350,
        sheetWaitMs: 5500,
        linkWaitMs: 9500,
        tryAgainWaitMs: 2200,
        retryCooldownMs: 2000,
        rateLimitBufferMs: 15000,
        rateLimitFallbackMs: 600000,
        takenNextDelayMs: 450,
        handoffMaxAgeMs: 180000,
        igFollowWaitMs: 18000,
        igLikeWaitMs: 18000,
        igConfirmWaitMs: 7000,
        igCloseDelayMs: 800,
        igAutoClose: true,
        igUpperMaxY: 620,
        followPollMs: 30000,
        checkWaitMs: 14000,
        afterCycleWaitMs: 1200,
        maxTryAgainPerCycle: 1,
        maxRowClicksWithoutStart: 2,
        maxTakenStreakBeforeRefresh: 5,
        maxSameUrlRetries: 1,
        maxStuckSameStep: 2,
        watchdogMs: 75000,

        breakAfterSuccess: 40,
        breakMinutes: 10
    };

    const isInstagram = location.hostname.toLowerCase().includes("instagram.com");
    const isPrSocial = location.hostname.toLowerCase().includes("pr.social");

    let igBusy = false;

    function gmGet(key, fallback) {
        try {
            if (window.AndroidBridge && typeof window.AndroidBridge.getValue === "function") {
                const raw = window.AndroidBridge.getValue(String(key));
                if (raw !== "") return raw;
            }
            if (typeof GM_getValue === "function") {
                const v = GM_getValue(key, null);
                if (v !== null && v !== undefined) return v;
            }
        } catch (_) {}
        return fallback;
    }

    function gmSet(key, val) {
        try {
            if (window.AndroidBridge && typeof window.AndroidBridge.setValue === "function") {
                window.AndroidBridge.setValue(String(key), String(val));
                return;
            }
            if (typeof GM_setValue === "function") GM_setValue(key, val);
        } catch (_) {}
    }

    function loadJson(key, fallback) {
        try {
            const raw = gmGet(key, "");
            if (raw) return JSON.parse(raw);
        } catch (_) {}
        return fallback;
    }

    function saveJson(key, obj) { gmSet(key, JSON.stringify(obj)); }

    function loadState() {
        const st = loadJson(STATE_KEY, null);
        if (st) return st;
        try { return JSON.parse(sessionStorage.getItem(STATE_KEY) || "{}"); } catch (_) { return {}; }
    }

    function saveState(st) {
        const raw = JSON.stringify(st);
        gmSet(STATE_KEY, raw);
        try { sessionStorage.setItem(STATE_KEY, raw); } catch (_) {}
    }

    function loadHandoff() { return loadJson(HANDOFF_KEY, null); }
    function saveHandoff(obj) { saveJson(HANDOFF_KEY, obj); }
    function loadActiveTask() { return loadJson(ACTIVE_TASK_KEY, { url: "", count: 0, at: 0 }); }
    function saveActiveTask(obj) { saveJson(ACTIVE_TASK_KEY, obj); }

    const saved = loadState();
    let running = Boolean(saved.running);
    let successCount = Number(saved.successCount || 0);
    let streakCount = Number(saved.streakCount || 0);
    let breakAfterSuccess = Number.isFinite(Number(saved.breakAfterSuccess)) ? Number(saved.breakAfterSuccess) : CFG.breakAfterSuccess;
    let breakMinutes = Number.isFinite(Number(saved.breakMinutes)) ? Number(saved.breakMinutes) : CFG.breakMinutes;
    let logs = Array.isArray(saved.logs) ? saved.logs.slice(-250) : [];
    let lastOpenedUrl = "";
    let lastProgressAt = Date.now();

    function markProgress() { lastProgressAt = Date.now(); }

    function persistNow() {
        saveState({ running, successCount, streakCount, breakAfterSuccess, breakMinutes, logs });
    }

    function pushSharedLog(msg) {
        const st = loadState();
        const list = Array.isArray(st.logs) ? st.logs.slice(-249) : [];
        const t = new Date().toTimeString().slice(0, 8);
        list.push(`[${t}] ${msg}`);
        logs = list;
        saveState({
            running,
            successCount: Math.max(successCount, Number(st.successCount || 0)),
            streakCount: Math.max(streakCount, Number(st.streakCount || 0)),
            breakAfterSuccess,
            breakMinutes,
            logs: list
        });
    }

    function normalizeUrl(u) {
        return String(u || "").split("?")[0].replace(/\/+$/, "").toLowerCase();
    }

    function closeIgNow() {
        try {
            if (window.AndroidBridge && typeof window.AndroidBridge.closeIg === "function") {
                window.AndroidBridge.closeIg();
                return;
            }
        } catch (_) {}
        try { window.close(); } catch (_) {}
        setTimeout(() => {
            try { if (history.length > 1) history.back(); } catch (_) {}
        }, 400);
    }

    const origOpen = window.open;
    window.open = function (url, ...args) {
        if (url) lastOpenedUrl = String(url);
        return origOpen.apply(this, [url, ...args]);
    };

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    function isVisible(el, panelEl = null) {
        if (!el || (panelEl && panelEl.contains(el))) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        const cs = getComputedStyle(el);
        return cs.display !== "none" && cs.visibility !== "hidden" && parseFloat(cs.opacity) > 0;
    }

    function isDisabled(el) {
        if (!el) return true;
        const target = el.closest("button,a,[role='button']") || el;
        return Boolean(target.disabled || target.getAttribute("aria-disabled") === "true");
    }

    function realClick(el) {
        if (!el) return false;
        const target = el.closest("button,a,[role='button']") || el;
        if (isDisabled(target)) return false;
        try { target.scrollIntoView({ block: "center", inline: "nearest" }); } catch (_) {}
        try { target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true })); } catch (_) {}
        try { HTMLElement.prototype.click.call(target); } catch (_) { target.click(); }
        return true;
    }

    function clickElementAtCenter(el) {
        if (!el || isDisabled(el)) return false;
        const r = el.getBoundingClientRect();
        const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (topEl && (el.contains(topEl) || topEl === el) && !isDisabled(topEl)) {
            return realClick(topEl);
        }
        return realClick(el);
    }

    function findTextEl(needle, exact = false, panelEl = null) {
        const q = (needle || "").trim().toLowerCase();
        if (!q) return null;
        const els = Array.from(document.querySelectorAll("button,a,b,div,span,[role='button']"));
        for (const el of els) {
            if (!isVisible(el, panelEl)) continue;
            const txt = (el.innerText || el.textContent || "").trim().toLowerCase();
            const match = exact ? txt === q : (txt === q || (txt.length <= 60 && txt.includes(q)));
            if (match) {
                const target = el.closest("button,a,[role='button']") || el;
                if (!isDisabled(target)) return target;
            }
        }
        return null;
    }

    function findCheckButton(panelEl = null) {
        const btns = Array.from(document.querySelectorAll("button,[role='button']"))
            .filter((el) => isVisible(el, panelEl) && !isDisabled(el));
        for (const lbl of CFG.checkLabels) {
            const exact = btns.find((el) => (el.innerText || el.textContent || "").trim().toLowerCase() === lbl);
            if (exact) return exact;
        }
        for (const lbl of CFG.checkLabels) {
            const partial = btns.find((el) => {
                const t = (el.innerText || el.textContent || "").trim().toLowerCase();
                return t.length <= 45 && t.includes(lbl);
            });
            if (partial) return partial;
        }
        return null;
    }

    function hasPageText(needle, panelEl = null) {
        const q = (needle || "").trim().toLowerCase();
        if (!q) return false;
        const els = Array.from(document.querySelectorAll("p,b,h1,h2,h3,div,span"));
        for (const el of els) {
            if (!isVisible(el, panelEl)) continue;
            const txt = (el.innerText || el.textContent || "").trim().toLowerCase();
            if (txt.length <= 220 && txt.includes(q)) return true;
        }
        return false;
    }

    function getScreenFingerprint() {
        const bodyTxt = ((document.body && (document.body.innerText || document.body.textContent)) || "")
            .replace(/\s+/g, " ").trim().slice(0, 320).toLowerCase();
        return `${location.pathname}::${bodyTxt}`;
    }

    function hasIgUnavailableError() {
        const txt = ((document.body && (document.body.innerText || document.body.textContent)) || "").toLowerCase();
        return (
            txt.includes("sorry, this page isn't available") ||
            txt.includes("page may have been removed") ||
            txt.includes("link you followed may be broken")
        );
    }

    function findAnyLabel(labels, exact = false, panelEl = null) {
        for (const lbl of labels) {
            const el = findTextEl(lbl, exact, panelEl);
            if (el) return el;
        }
        return null;
    }

    function findListRowButton(panelEl = null) {
        const btns = Array.from(document.querySelectorAll("button,[role='button']"))
            .filter((el) => isVisible(el, panelEl) && !isDisabled(el));
        return btns.find((el) => {
            const t = (el.innerText || el.textContent || "").trim().toLowerCase();
            const r = el.getBoundingClientRect();
            return (t.includes(CFG.rowText) || t.includes(CFG.likeRowText)) && t.includes("left") && r.height >= 48;
        }) || null;
    }

    function findLikeBtn() {
        const svgs = Array.from(document.querySelectorAll("svg[aria-label]"));
        for (const svg of svgs) {
            const label = (svg.getAttribute("aria-label") || "").trim().toLowerCase();
            if (label === "unlike") return { alreadyLiked: true, el: null };
            if (label === "like") {
                const btn = svg.closest("button,[role='button']") || svg;
                if (isVisible(btn)) return { alreadyLiked: false, el: btn };
            }
        }
        const btns = Array.from(document.querySelectorAll("button[aria-label],[role='button'][aria-label]"));
        for (const btn of btns) {
            if (!isVisible(btn)) continue;
            const aria = (btn.getAttribute("aria-label") || "").trim().toLowerCase();
            const pressed = btn.getAttribute("aria-pressed");
            if (aria === "unlike" || (aria === "like" && pressed === "true")) return { alreadyLiked: true, el: null };
            if (aria === "like") return { alreadyLiked: false, el: btn };
        }
        return { alreadyLiked: false, el: null };
    }

    function getIgFollowButton() {
        const candidates = Array.from(document.querySelectorAll("button,[role='button']"))
            .filter((el) => {
                if (!isVisible(el)) return false;
                const r = el.getBoundingClientRect();
                return r.top >= 0 && r.top <= CFG.igUpperMaxY;
            })
            .sort((a, b) => (a.tagName === "BUTTON" ? -1 : 1) - (b.tagName === "BUTTON" ? -1 : 1));
        for (const el of candidates) {
            const txt = (el.innerText || el.textContent || "").trim().toLowerCase();
            const aria = (el.getAttribute("aria-label") || "").trim().toLowerCase();
            if (txt.includes("following") || txt.includes("requested") || txt.includes("unfollow")) continue;
            if (aria.includes("following") || aria.includes("requested") || aria.includes("unfollow")) continue;
            if (txt === "follow" || txt === "follow back" || aria.startsWith("follow ")) return el;
        }
        return null;
    }

    function isIgConfirmed() {
        const candidates = Array.from(document.querySelectorAll("button,[role='button']"))
            .filter((el) => {
                if (!isVisible(el)) return false;
                const r = el.getBoundingClientRect();
                return r.top >= 0 && r.top <= CFG.igUpperMaxY;
            });
        return candidates.some((el) => {
            const txt = (el.innerText || el.textContent || "").trim().toLowerCase();
            const aria = (el.getAttribute("aria-label") || "").trim().toLowerCase();
            return txt.startsWith("following") || txt.startsWith("requested") || aria.includes("following") || aria.includes("requested");
        });
    }

    function attachDrag(handle, target, storageKey) {
        if (!handle || !target) return;
        let dragging = false, moved = false, startX = 0, startY = 0, origLeft = 0, origTop = 0;

        handle.addEventListener("pointerdown", (e) => {
            if (e.target && e.target.closest("button")) return;
            const rect = target.getBoundingClientRect();
            dragging = true;
            moved = false;
            startX = e.clientX;
            startY = e.clientY;
            origLeft = rect.left;
            origTop = rect.top;
            target.style.right = "auto";
            target.style.left = `${origLeft}px`;
            target.style.top = `${origTop}px`;
            try { handle.setPointerCapture(e.pointerId); } catch (_) {}
        });

        handle.addEventListener("pointermove", (e) => {
            if (!dragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (Math.hypot(dx, dy) > 6) moved = true;
            if (!moved) return;
            const maxX = Math.max(8, window.innerWidth - target.offsetWidth - 8);
            const maxY = Math.max(8, window.innerHeight - target.offsetHeight - 8);
            const nextX = Math.min(maxX, Math.max(8, origLeft + dx));
            const nextY = Math.min(maxY, Math.max(8, origTop + dy));
            target.style.left = `${nextX}px`;
            target.style.top = `${nextY}px`;
        });

        const finish = (e) => {
            if (!dragging) return;
            dragging = false;
            try { handle.releasePointerCapture(e.pointerId); } catch (_) {}
            if (moved) {
                const rect = target.getBoundingClientRect();
                if (storageKey) saveJson(storageKey, { left: Math.round(rect.left), top: Math.round(rect.top) });
                e.preventDefault();
                e.stopPropagation();
            }
        };
        handle.addEventListener("pointerup", finish, true);
        handle.addEventListener("pointercancel", finish, true);
    }

    function initIgHud() {
        if (document.getElementById("tch-ig-hud")) return null;
        const box = document.createElement("div");
        box.id = "tch-ig-hud";
        const savedPos = loadJson(IG_HUD_POS_KEY, null);
        const startLeft = savedPos && Number.isFinite(Number(savedPos.left)) ? Number(savedPos.left) : 16;
        const startTop = savedPos && Number.isFinite(Number(savedPos.top)) ? Number(savedPos.top) : Math.max(16, window.innerHeight - 135);
        box.style.cssText = [
            "position:fixed", `left:${startLeft}px`, `top:${startTop}px`, "z-index:2147483647",
            "background:#12161f", "color:#f8fafc", "border:1px solid #38bdf8",
            "border-radius:10px", "padding:8px 10px", "font-size:11px",
            "font-family:system-ui,-apple-system,sans-serif", "max-width:270px",
            "box-shadow:0 10px 24px rgba(0,0,0,0.5)", "touch-action:none"
        ].join(";");
        box.innerHTML = `
            <div id="tch-ig-hdr" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;cursor:grab;touch-action:none;">
                <strong style="color:#38bdf8;">IG Worker v1.9.9</strong>
                <span style="display:flex;gap:4px;">
                    <button id="tch-ig-back" style="background:#1e293b;color:#fff;border:1px solid #475569;border-radius:5px;padding:2px 6px;font-size:10px;">Back</button>
                    <button id="tch-ig-close" style="background:#7f1d1d;color:#fff;border:1px solid #ef4444;border-radius:5px;padding:2px 6px;font-size:10px;">Close</button>
                </span>
            </div>
            <div id="tch-ig-msg" style="color:#cbd5e1;word-break:break-word;">Scanning...</div>
        `;
        document.documentElement.appendChild(box);
        attachDrag(box.querySelector("#tch-ig-hdr"), box, IG_HUD_POS_KEY);
        const msgEl = box.querySelector("#tch-ig-msg");
        box.querySelector("#tch-ig-back").addEventListener("click", () => { try { if (history.length > 1) history.back(); } catch (_) {} });
        box.querySelector("#tch-ig-close").addEventListener("click", () => closeIgNow());
        return (txt) => { msgEl.textContent = txt; };
    }

    async function runInstagramWorker() {
        if (igBusy) return;
        igBusy = true;
        try {
            const state = loadState();
            const handoff = loadHandoff();
            const nonce = handoff && handoff.nonce ? String(handoff.nonce) : "";
            const freshHandoff = handoff && (Date.now() - Number(handoff.at || 0) < CFG.handoffMaxAgeMs);
            if (!state.running && !freshHandoff) { initIgHud(); return; }

            const setHud = initIgHud();
            await sleep(450);

            if (hasIgUnavailableError()) {
                saveHandoff({ nonce, status: "page_unavailable", reason: "page_unavailable", consumed: false, at: Date.now(), url: location.href });
                pushSharedLog("IG error: page_unavailable");
                await sleep(CFG.igCloseDelayMs);
                if (CFG.igAutoClose) closeIgNow();
                return;
            }

            const isPostUrl = /instagram\.com\/(p|reel|reels|tv)\//i.test(location.href);
            if (isPostUrl) {
                const t0 = Date.now();
                let clickedLike = false, liked = false, reason = "no_like_btn";
                while (Date.now() - t0 < CFG.igLikeWaitMs) {
                    const found = findLikeBtn();
                    if (found.alreadyLiked) { liked = true; reason = clickedLike ? "like_confirmed" : "already_liked"; break; }
                    if (found.el) {
                        realClick(found.el);
                        clickedLike = true; reason = "clicked_like";
                        await sleep(900);
                        if (findLikeBtn().alreadyLiked) { liked = true; reason = "like_confirmed"; break; }
                    }
                    await sleep(500);
                }
                const status = liked ? "liked" : (clickedLike ? "clicked_unconfirmed" : "no_button");
                saveHandoff({ nonce, status, reason, consumed: false, at: Date.now(), url: location.href });
                if (liked) {
                    if (setHud) setHud("Liked -> returning...");
                    await sleep(CFG.igCloseDelayMs);
                    if (CFG.igAutoClose) closeIgNow();
                }
                return;
            }

            const t0 = Date.now();
            let clickedFollow = false, confirmed = false, reason = "no_follow_btn";
            while (Date.now() - t0 < CFG.igFollowWaitMs) {
                if (isIgConfirmed()) { confirmed = true; reason = "following"; break; }
                const btn = getIgFollowButton();
                if (btn) {
                    realClick(btn);
                    clickedFollow = true; reason = "clicked_follow";
                    const c0 = Date.now();
                    while (Date.now() - c0 < CFG.igConfirmWaitMs) {
                        if (isIgConfirmed()) { confirmed = true; reason = "following"; break; }
                        await sleep(400);
                    }
                    if (confirmed) break;
                }
                await sleep(550);
            }
            const status = confirmed ? "following" : (clickedFollow ? "clicked_unconfirmed" : "no_button");
            saveHandoff({ nonce, status, reason, consumed: false, at: Date.now(), url: location.href });
            if (confirmed) {
                if (setHud) setHud("Following -> returning...");
                await sleep(CFG.igCloseDelayMs);
                if (CFG.igAutoClose) closeIgNow();
            }
        } finally {
            igBusy = false;
        }
    }

    function initPrSocialUI() {
        if (document.getElementById("tch-root")) return;

        let menuOpen = false;
        let lastCheckedKey = "";
        let consecutiveRowClicks = 0;
        let takenStreak = 0;

        const tele = Object.assign({
            cycles: 0,
            ok: 0,
            taken: 0,
            missClicks: 0,
            igTimeout: 0,
            igUnavailable: 0,
            checkHold: 0,
            bootCount: 0,
            avgCycleMs: 0,
            lastCycleAt: 0
        }, loadJson(TELE_KEY, {}));
        tele.bootCount = Number(tele.bootCount || 0) + 1;
        saveJson(TELE_KEY, tele);

        const style = document.createElement("style");
        style.id = "tch-style";
        style.textContent = `
            #tch-root { position: fixed; top: 72px; right: 14px; z-index: 2147483647; font-family: system-ui, -apple-system, sans-serif; font-size: 12px; }
            #tch-mini { display: flex; align-items: center; gap: 6px; touch-action: none; cursor: grab; }
            .tch-fab { border: 1px solid #334155; border-radius: 999px; color: #f8fafc; padding: 8px 12px; font-weight: 700; font-size: 12px; cursor: pointer; box-shadow: 0 8px 22px rgba(0,0,0,0.45); touch-action: manipulation; }
            .tch-fab.idle { background: #15803d; border-color: #22c55e; }
            .tch-fab.stop { background: #991b1b; border-color: #ef4444; }
            .tch-fab.gear { background: #1e293b; border-color: #475569; padding: 8px 10px; }
            .tch-live-pill { background: #0f172a; color: #4ade80; border: 1px solid #22c55e; border-radius: 999px; padding: 6px 10px; font-weight: 800; font-size: 11px; white-space: nowrap; }
            #tch-panel { display: none; margin-top: 8px; width: 315px; background: #12161f; color: #eef2f7; border: 1px solid #2b3548; border-radius: 12px; overflow: hidden; box-shadow: 0 12px 28px rgba(0,0,0,0.55); }
            #tch-panel.open { display: block; }
            #tch-hdr { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px; background: #1b2230; border-bottom: 1px solid #2b3548; cursor: grab; touch-action: none; }
            #tch-counters { display: flex; gap: 5px; }
            .tch-pill { background: #166534; color: #dcfce7; padding: 2px 7px; border-radius: 999px; font-weight: 700; font-size: 11px; }
            .tch-pill.streak { background: #1e3a8a; color: #dbeafe; }
            #tch-body { padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
            .tch-row { display: flex; gap: 5px; flex-wrap: wrap; }
            .tch-btn { flex: 1; min-width: 60px; border: 1px solid #334155; background: #1e293b; color: #f8fafc; padding: 6px 7px; border-radius: 8px; font-weight: 600; font-size: 11px; cursor: pointer; }
            .tch-btn.primary { background: #15803d; border-color: #22c55e; }
            .tch-btn.stop { background: #991b1b; border-color: #ef4444; }
            .tch-btn.active { background: #1d4ed8; border-color: #60a5fa; }
            .tch-btn.accent { background: #0f766e; border-color: #2dd4bf; }
            #tch-status { font-size: 11px; color: #94a3b8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            #tch-script-meta { font-size: 10px; color: #67e8f9; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .tch-drawer { display: none; border-top: 1px solid #2b3548; background: #0b0e14; padding: 8px 10px; max-height: 230px; overflow: auto; }
            .tch-drawer.open { display: block; }
            .tch-mono { font-family: ui-monospace, Menlo, monospace; font-size: 11px; white-space: pre-wrap; word-break: break-word; }
        `;
        document.documentElement.appendChild(style);

        const root = document.createElement("div");
        root.id = "tch-root";
        const savedPos = loadJson(PR_HUD_POS_KEY, null);
        if (savedPos && Number.isFinite(Number(savedPos.left)) && Number.isFinite(Number(savedPos.top))) {
            root.style.right = "auto";
            root.style.left = `${Number(savedPos.left)}px`;
            root.style.top = `${Number(savedPos.top)}px`;
        }

        const scriptStatus = (typeof window.TCH_getScriptStatus === "function") ? window.TCH_getScriptStatus() : "Default";

        root.innerHTML = `
            <div id="tch-mini">
                <span id="tch-live" class="tch-live-pill">OK: ${successCount} · S: ${streakCount}/${breakAfterSuccess || "∞"}</span>
                <button id="tch-fab-run" class="tch-fab ${running ? "stop" : "idle"}">${running ? "Stop" : "Cycle"}</button>
                <button id="tch-fab-menu" class="tch-fab gear">☰</button>
            </div>
            <div id="tch-panel">
                <div id="tch-hdr">
                    <span style="font-weight:700;font-size:13px;">Cycle v1.9.9</span>
                    <div id="tch-counters">
                        <span id="tch-count" class="tch-pill">OK: ${successCount}</span>
                        <span id="tch-streak" class="tch-pill streak">S: ${streakCount}/${breakAfterSuccess || "∞"}</span>
                    </div>
                </div>
                <div id="tch-body">
                    <div class="tch-row">
                        <button id="tch-toggle" class="tch-btn ${running ? "stop" : "primary"}">${running ? "Stop" : "Start"}</button>
                        <button id="tch-log-btn" class="tch-btn">Log</button>
                        <button id="tch-idea-btn" class="tch-btn">Idea</button>
                    </div>
                    <div class="tch-row">
                        <button id="tch-script-btn" class="tch-btn accent">Script</button>
                        <button id="tch-pip-btn" class="tch-btn">PiP</button>
                    </div>
                    <div id="tch-script-meta">Script: ${scriptStatus}</div>
                    <div id="tch-status">Ready</div>
                </div>
                <div id="tch-log-drawer" class="tch-drawer">
                    <div class="tch-row" style="margin-bottom:6px;">
                        <button id="tch-copy-log" class="tch-btn">Copy</button>
                        <button id="tch-clear-log" class="tch-btn">Clear</button>
                    </div>
                    <div id="tch-log-list" class="tch-mono"></div>
                </div>
                <div id="tch-idea-drawer" class="tch-drawer">
                    <div class="tch-row" style="margin-bottom:6px;">
                        <button id="tch-copy-idea" class="tch-btn">Copy Idea</button>
                        <button id="tch-reset-idea" class="tch-btn">Reset Stats</button>
                    </div>
                    <div id="tch-idea-list" class="tch-mono"></div>
                </div>
            </div>
        `;
        document.documentElement.appendChild(root);

        const $ = (s) => root.querySelector(s);
        const panel = $("#tch-panel"), liveEl = $("#tch-live");
        const fabRun = $("#tch-fab-run"), fabMenu = $("#tch-fab-menu");
        const toggleBtn = $("#tch-toggle"), logBtn = $("#tch-log-btn"), ideaBtn = $("#tch-idea-btn");
        const scriptBtn = $("#tch-script-btn"), pipBtn = $("#tch-pip-btn");
        const statusEl = $("#tch-status"), countEl = $("#tch-count"), streakEl = $("#tch-streak");
        const logDrawer = $("#tch-log-drawer"), logList = $("#tch-log-list");
        const ideaDrawer = $("#tch-idea-drawer"), ideaList = $("#tch-idea-list");

        attachDrag($("#tch-mini"), root, PR_HUD_POS_KEY);
        attachDrag($("#tch-hdr"), root, PR_HUD_POS_KEY);

        function buildIdeasReport() {
            const ideas = [];
            const total = Math.max(1, tele.cycles);
            const takenRate = tele.taken / total;

            if (takenRate > 0.45 && tele.cycles >= 10) {
                ideas.push(`• Stale pool (${Math.round(takenRate * 100)}% taken): maxTakenStreakBeforeRefresh 5 -> 3 koro ba category change koro.`);
            }
            if (tele.missClicks >= 6) {
                ideas.push(`• Miss clicks (${tele.missClicks}): PR.Social UI render slow; verifyTimeoutMs ~${CFG.verifyTimeoutMs}ms rakho.`);
            }
            if (tele.checkHold >= 2) {
                ideas.push(`• Check HOLD (${tele.checkHold}): beforeCheckDelayMs 800 -> 1500ms kore dekho.`);
            }
            if (tele.igTimeout >= 2) {
                ideas.push(`• IG timeout (${tele.igTimeout}): openIg/nonce handoff check koro; overlay close hobar age save hocche kina.`);
            }
            if (tele.igUnavailable >= 2) {
                ideas.push(`• Broken IG links (${tele.igUnavailable}): auto-cancel active ache, skip threshold baranor dorkar nai.`);
            }
            if (tele.bootCount >= 6) {
                ideas.push(`• Reload spam (boots: ${tele.bootCount}): VM/WebView background-e reload korche; PiP ba keep-alive check koro.`);
            }
            if (!ideas.length) {
                ideas.push("• Healthy run: pacing balanced. Next upgrade: Follow/Like selector-er jonno MutationObserver fallback add kora.");
            }

            const avgSec = (tele.avgCycleMs / 1000).toFixed(1);
            return [
                `Cycles: ${tele.cycles} | OK: ${tele.ok} | Taken: ${tele.taken} | Avg: ${avgSec}s`,
                `Tuned: gap=${CFG.actionGapMs}ms, verify=${CFG.verifyTimeoutMs}ms, boots=${tele.bootCount}`,
                "",
                ...ideas
            ].join("\n");
        }

        function refreshIdeaDrawerIfOpen() {
            if (ideaDrawer.classList.contains("open")) {
                ideaList.textContent = buildIdeasReport();
            }
        }

        function adaptAfterCycle(cycleMs, outcome) {
            tele.cycles += 1;
            if (outcome === "ok") tele.ok += 1;
            if (outcome === "taken") tele.taken += 1;
            if (outcome === "hold") tele.checkHold += 1;
            if (outcome === "ig_timeout") tele.igTimeout += 1;
            if (outcome === "ig_unavail") tele.igUnavailable += 1;
            tele.avgCycleMs = tele.avgCycleMs ? Math.round(tele.avgCycleMs * 0.8 + cycleMs * 0.2) : cycleMs;
            tele.lastCycleAt = Date.now();

            if (tele.missClicks >= 8 && CFG.verifyTimeoutMs < 2400) {
                CFG.verifyTimeoutMs += 300;
            } else if (tele.ok > 0 && tele.ok % 10 === 0 && tele.missClicks === 0 && CFG.actionGapMs > 300) {
                CFG.actionGapMs = Math.max(300, CFG.actionGapMs - 100);
            }
            saveJson(TELE_KEY, tele);
            refreshIdeaDrawerIfOpen();
        }

        function syncRunButtons() {
            fabRun.textContent = running ? "Stop" : "Cycle";
            fabRun.classList.toggle("stop", running);
            fabRun.classList.toggle("idle", !running);
            toggleBtn.textContent = running ? "Stop" : "Start";
            toggleBtn.classList.toggle("stop", running);
            toggleBtn.classList.toggle("primary", !running);
        }

        function updateCounterUI() {
            const cap = breakAfterSuccess > 0 ? breakAfterSuccess : "∞";
            liveEl.textContent = `OK: ${successCount} · S: ${streakCount}/${cap}`;
            countEl.textContent = `OK: ${successCount}`;
            streakEl.textContent = `S: ${streakCount}/${cap}`;
        }

        function addLog(msg) {
            const line = `[${new Date().toTimeString().slice(0, 8)}] ${msg}`;
            logs.push(line);
            if (logs.length > 250) logs.shift();
            logList.textContent = logs.join("\n");
            logList.scrollTop = logList.scrollHeight;
            statusEl.textContent = msg;
            persistNow();
        }
        logList.textContent = logs.join("\n");

        function copyText(text, label) {
            try { if (typeof GM_setClipboard === "function") { GM_setClipboard(text); addLog(`${label} copied`); return; } } catch (_) {}
            if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).catch(() => {});
        }

        fabRun.addEventListener("click", () => toggleRun());
        fabMenu.addEventListener("click", () => { menuOpen = !menuOpen; panel.classList.toggle("open", menuOpen); });
        toggleBtn.addEventListener("click", () => toggleRun());

        scriptBtn.addEventListener("click", () => {
            if (typeof window.TCH_openScriptMenu === "function") window.TCH_openScriptMenu();
            else addLog("Script bridge unavailable");
        });

        pipBtn.addEventListener("click", () => {
            if (typeof window.TCH_enterPip === "function") window.TCH_enterPip();
            else addLog("PiP bridge unavailable");
        });

        logBtn.addEventListener("click", () => {
            ideaDrawer.classList.remove("open");
            ideaBtn.classList.remove("active");
            logDrawer.classList.toggle("open");
            logBtn.classList.toggle("active", logDrawer.classList.contains("open"));
        });

        ideaBtn.addEventListener("click", () => {
            logDrawer.classList.remove("open");
            logBtn.classList.remove("active");
            ideaList.textContent = buildIdeasReport();
            ideaDrawer.classList.toggle("open");
            ideaBtn.classList.toggle("active", ideaDrawer.classList.contains("open"));
        });

        $("#tch-copy-log").addEventListener("click", () => copyText(logs.join("\n"), "Log"));
        $("#tch-clear-log").addEventListener("click", () => { logs = []; logList.textContent = ""; persistNow(); });
        $("#tch-copy-idea").addEventListener("click", () => copyText(buildIdeasReport(), "Idea"));
        $("#tch-reset-idea").addEventListener("click", () => {
            Object.assign(tele, {
                cycles: 0, ok: 0, taken: 0, missClicks: 0, igTimeout: 0,
                igUnavailable: 0, checkHold: 0, bootCount: 1, avgCycleMs: 0, lastCycleAt: 0
            });
            saveJson(TELE_KEY, tele);
            ideaList.textContent = buildIdeasReport();
            addLog("Telemetry stats reset");
        });

        function findStartButton() {
            const btns = Array.from(document.querySelectorAll("button,[role='button']")).filter((el) => isVisible(el, root) && !isDisabled(el));
            return btns.find((el) => {
                const t = (el.innerText || "").trim().toLowerCase();
                return t === "start" || t.startsWith("start ");
            }) || null;
        }

        function findIgLink() {
            return Array.from(document.querySelectorAll("a[href]")).find((a) => isVisible(a, root) && a.href.toLowerCase().includes(CFG.linkHost)) || null;
        }

        function extractTargetUrlFromPage() {
            const anchor = Array.from(document.querySelectorAll("a[href]")).find((a) => isVisible(a, root) && a.href.toLowerCase().includes("instagram.com/"));
            return anchor ? anchor.href : (lastOpenedUrl || "");
        }

        async function waitForScreenChange(beforeFp, timeoutMs = CFG.verifyTimeoutMs) {
            const t0 = Date.now();
            while (running && Date.now() - t0 < timeoutMs) {
                if (getScreenFingerprint() !== beforeFp) return true;
                await sleep(180);
            }
            return false;
        }

        async function clickFast(label, timeoutMs, customFinder, gapMs, requireChange) {
            const t0 = Date.now();
            while (running && Date.now() - t0 < timeoutMs) {
                const el = customFinder ? customFinder() : findTextEl(label, false, root);
                if (el && !isDisabled(el)) {
                    const beforeFp = getScreenFingerprint();
                    if (!clickElementAtCenter(el)) { await sleep(200); continue; }
                    if (!requireChange) { markProgress(); if (gapMs > 0) await sleep(gapMs); return true; }
                    const changed = await waitForScreenChange(beforeFp, timeoutMs);
                    markProgress();
                    if (changed) { if (gapMs > 0) await sleep(gapMs); return true; }
                    if (gapMs > 0) await sleep(gapMs);
                    return true;
                }
                await sleep(250);
            }
            tele.missClicks += 1;
            saveJson(TELE_KEY, tele);
            refreshIdeaDrawerIfOpen();
            return false;
        }

        async function handleNoTasksRefresh() {
            if (!hasPageText(CFG.noTasksText, root) && takenStreak < CFG.maxTakenStreakBeforeRefresh) return false;
            takenStreak = 0;
            addLog("Refreshing Tasks pool...");
            await clickFast("Tasks", 2200, () => {
                const els = Array.from(document.querySelectorAll("a,button,[role='button']"));
                return els.find((el) => isVisible(el, root) && (el.innerText || "").trim().toLowerCase() === CFG.tasksNavText) || null;
            }, 900, false);
            return true;
        }

        async function clickCheckButton(timeoutMs) {
            const t0 = Date.now();
            while (running && Date.now() - t0 < timeoutMs) {
                const el = findCheckButton(root);
                if (el) {
                    const label = (el.innerText || el.textContent || "Check").trim();
                    const ok = await clickFast(label, 1800, () => findCheckButton(root), 500, false);
                    if (ok) return true;
                }
                await sleep(350);
            }
            return false;
        }

        function makeNonce() { return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`; }

        async function finishCheckAndNext(dedupKey, labelPrefix = "") {
            await sleep(CFG.beforeCheckDelayMs);
            const checked = await clickCheckButton(CFG.checkWaitMs);
            if (!checked) { addLog(`${labelPrefix}HOLD: Check`); await sleep(1500); return "hold"; }
            await sleep(CFG.beforeNextDelayMs);
            await clickFast(CFG.nextText, 2400, null, 250, false);
            lastCheckedKey = dedupKey;
            successCount += 1;
            streakCount += 1;
            takenStreak = 0;
            consecutiveRowClicks = 0;
            saveActiveTask({ url: "", count: 0, at: 0 });
            updateCounterUI();
            persistNow();
            markProgress();
            addLog(`${labelPrefix}OK #${successCount} (S:${streakCount})`);
            return "ok";
        }

        async function openIgTarget(igLink, nonce) {
            const targetUrl = extractTargetUrlFromPage() || (igLink && igLink.href) || "";
            saveHandoff({ nonce, status: "pending", consumed: false, at: Date.now(), url: targetUrl });
            if (igLink) {
                clickElementAtCenter(igLink);
                await sleep(500);
            }
            const afterUrl = extractTargetUrlFromPage() || targetUrl;
            if (!lastOpenedUrl && afterUrl && window.AndroidBridge && typeof window.AndroidBridge.openIg === "function") {
                try {
                    window.AndroidBridge.openIg(afterUrl);
                    lastOpenedUrl = afterUrl;
                    return afterUrl;
                } catch (_) {}
            }
            return afterUrl;
        }

        async function waitForIgReturnAndConfirm(nonce, targetUrl, labelPrefix = "") {
            const retStart = Date.now();
            let handoffResult = null;
            const normTarget = normalizeUrl(targetUrl);

            while (running && Date.now() - retStart < CFG.followPollMs) {
                if (document.hidden) { await sleep(600); continue; }
                const h = loadHandoff();
                if (h && !h.consumed && h.status && h.status !== "pending" && h.nonce === nonce) {
                    handoffResult = h;
                    break;
                }
                await sleep(450);
            }
            if (!running) return "stopped";
            const status = handoffResult ? handoffResult.status : "timeout";
            if (handoffResult) saveHandoff({ ...handoffResult, consumed: true });

            if (status === "page_unavailable") {
                await clickFast("Cancel task", 2200, () => findTextEl(CFG.cancelTaskText, false, root), 350, false);
                await clickFast("Yes, cancel it", 2200, () => findTextEl(CFG.confirmCancelText, false, root), 350, false);
                await clickFast(CFG.nextText, 2200, null, 250, false);
                return "ig_unavail";
            }
            if (status !== "following" && status !== "liked") {
                await clickFast(CFG.nextText, 2200, null, 250, false);
                return "ig_timeout";
            }
            const dedupKey = `${nonce}|${normTarget}`;
            if (lastCheckedKey === dedupKey) {
                await clickFast(CFG.nextText, 2200, null, 250, false);
                return "dup";
            }
            return finishCheckAndNext(dedupKey, labelPrefix);
        }

        async function handleInProgressCardOrModal() {
            const hasModal = hasPageText(CFG.inProgressModalText, root);
            const hasCard = hasPageText(CFG.inProgressText, root) && findAnyLabel(CFG.continueLabels, false, root);
            if (!hasModal && !hasCard) return null;

            lastOpenedUrl = "";
            await clickFast("Continue", 2000, () => findAnyLabel(CFG.continueLabels, false, root), 400, false);

            let igLink = null;
            const scanStart = Date.now();
            while (running && Date.now() - scanStart < 3500) {
                if (findCheckButton(root)) {
                    const h = loadHandoff();
                    if (h && !h.consumed && (h.status === "following" || h.status === "liked")) {
                        saveHandoff({ ...h, consumed: true });
                        return finishCheckAndNext(`reload|${normalizeUrl(h.url)}`, "Rec: ");
                    }
                }
                igLink = findIgLink();
                if (igLink || lastOpenedUrl) break;
                await sleep(300);
            }
            const targetUrl = extractTargetUrlFromPage() || (igLink && igLink.href) || "";
            if (!targetUrl && !igLink) { await clickFast(CFG.nextText, 2000, null, 250, false); return "skip"; }

            const active = loadActiveTask();
            const isSame = active.url && normalizeUrl(active.url) === normalizeUrl(targetUrl);
            const retryCount = isSame ? Number(active.count || 0) + 1 : 1;
            saveActiveTask({ url: targetUrl, count: retryCount, at: Date.now() });
            if (retryCount > CFG.maxSameUrlRetries) {
                saveActiveTask({ url: "", count: 0, at: 0 });
                await clickFast(CFG.nextText, 2000, null, 250, false);
                return "skip";
            }
            const nonce = makeNonce();
            const openedUrl = await openIgTarget(igLink, nonce);
            return waitForIgReturnAndConfirm(nonce, openedUrl || targetUrl, "Rec: ");
        }

        async function runCycle() {
            if (!running) return;
            while (running && document.hidden) await sleep(800);
            if (!running) return;

            if (Date.now() - lastProgressAt > CFG.watchdogMs) {
                markProgress();
                location.reload();
                return;
            }

            const cStart = Date.now();
            let outcome = "other";
            lastOpenedUrl = "";

            if (await handleNoTasksRefresh()) {
                adaptAfterCycle(Date.now() - cStart, "refresh");
                return;
            }

            const recOutcome = await handleInProgressCardOrModal();
            if (recOutcome) {
                adaptAfterCycle(Date.now() - cStart, recOutcome);
                return;
            }

            if (hasPageText(CFG.takenText, root)) {
                takenStreak += 1;
                await clickFast(CFG.nextText, 2200, null, CFG.takenNextDelayMs, false);
                adaptAfterCycle(Date.now() - cStart, "taken");
                return;
            }

            let startBtn = findStartButton();
            if (!startBtn) {
                if (consecutiveRowClicks >= CFG.maxRowClicksWithoutStart) {
                    consecutiveRowClicks = 0;
                    await handleNoTasksRefresh();
                    adaptAfterCycle(Date.now() - cStart, "refresh");
                    return;
                }
                const opened = await clickFast("Task row", 1800, () => findListRowButton(root), 300, false);
                if (!opened) { await sleep(800); adaptAfterCycle(Date.now() - cStart, "miss"); return; }
                consecutiveRowClicks += 1;
                const tSheet = Date.now();
                while (running && Date.now() - tSheet < CFG.sheetWaitMs) {
                    startBtn = findStartButton();
                    if (startBtn) break;
                    await sleep(250);
                }
            }
            if (!running || !startBtn) { adaptAfterCycle(Date.now() - cStart, "no_start"); return; }

            consecutiveRowClicks = 0;
            const nonce = makeNonce();
            saveHandoff({ nonce, status: "pending", consumed: false, at: Date.now() });
            await clickFast("Start", 2000, findStartButton, CFG.actionGapMs, false);

            let igLink = null, taken = false;
            const scanStart = Date.now();
            while (running && Date.now() - scanStart < CFG.linkWaitMs) {
                if (findTextEl(CFG.takenText, false, root)) { taken = true; break; }
                igLink = findIgLink();
                if (igLink || lastOpenedUrl) break;
                await sleep(300);
            }
            if (!running) return;

            if (taken) {
                takenStreak += 1;
                await clickFast(CFG.nextText, 2200, null, CFG.takenNextDelayMs, false);
                adaptAfterCycle(Date.now() - cStart, "taken");
                return;
            }

            const targetUrl = extractTargetUrlFromPage() || (igLink && igLink.href) || "";
            if (!targetUrl && !igLink) {
                await clickFast(CFG.nextText, 2000, null, 250, false);
                adaptAfterCycle(Date.now() - cStart, "skip");
                return;
            }

            saveActiveTask({ url: targetUrl, count: 1, at: Date.now() });
            const openedUrl = await openIgTarget(igLink, nonce);
            outcome = await waitForIgReturnAndConfirm(nonce, openedUrl || targetUrl, "");
            adaptAfterCycle(Date.now() - cStart, outcome);
            if (outcome !== "ok" || !running) return;

            if (breakAfterSuccess > 0 && breakMinutes > 0 && streakCount >= breakAfterSuccess) {
                const endAt = Date.now() + breakMinutes * 60000;
                while (running && Date.now() < endAt) {
                    markProgress();
                    await sleep(5000);
                }
                streakCount = 0; updateCounterUI(); persistNow();
            }
            await sleep(CFG.afterCycleWaitMs);
        }

        let loopActive = false;
        async function runner() {
            if (loopActive) return;
            loopActive = true;
            try {
                while (running) {
                    try { await runCycle(); }
                    catch (e) { if (running) addLog(`ERR: ${e && e.message ? e.message : e}`); await sleep(CFG.retryCooldownMs); }
                }
            } finally { loopActive = false; }
        }

        function toggleRun() {
            running = !running;
            persistNow(); syncRunButtons();
            if (running) {
                takenStreak = 0;
                markProgress();
                addLog("Cycle started (v1.9.9-smart)");
                runner();
            } else addLog("Cycle stopped");
        }

        addLog("Ready (v1.9.9-smart).");
        if (running) runner();
    }

    function boot() {
        if (isInstagram) runInstagramWorker();
        else if (isPrSocial) initPrSocialUI();
    }

    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
    else boot();

    setInterval(() => {
        if (isPrSocial && !document.getElementById("tch-root")) initPrSocialUI();
        if (isInstagram && !document.getElementById("tch-ig-hud")) runInstagramWorker();
    }, 2500);
})();
