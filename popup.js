document.addEventListener("DOMContentLoaded", async () => {
  // Tab switching
  const tabs = document.querySelectorAll(".tab");
  const contents = document.querySelectorAll(".tab-content");
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      tabs.forEach((t) => t.classList.remove("active"));
      contents.forEach((c) => c.classList.remove("active"));
      tab.classList.add("active");
      document.getElementById("tab-" + tab.dataset.tab).classList.add("active");
      if (tab.dataset.tab === "paste") {
        document.getElementById("paste-area").focus();
      }
    });
  });

  // Load settings into form
  const settings = await loadSettings();
  applyPopupTheme(settings);
  populateSettings(settings);

  // Helper: switch to a tab by name, with optional notice message
  function switchToTab(name, notice) {
    tabs.forEach((t) => t.classList.remove("active"));
    contents.forEach((c) => c.classList.remove("active"));
    const target = document.querySelector(`.tab[data-tab="${name}"]`);
    target.classList.add("active");
    document.getElementById("tab-" + name).classList.add("active");
    if (name === "paste" && notice) {
      const noticeEl = document.getElementById("paste-notice");
      document.getElementById("paste-notice-text").textContent = notice;
      noticeEl.classList.remove("hidden");
    }
  }

  // Dismiss notice
  document.getElementById("paste-notice-dismiss").addEventListener("click", () => {
    document.getElementById("paste-notice").classList.add("hidden");
    document.getElementById("btn-refresh-retry").classList.add("hidden");
  });

  // Try to extract text from a tab, with content-script injection fallback
  async function tryExtract(tabId) {
    // Attempt 1: send message to existing content script
    const r1 = await new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, { action: "extractText" }, (response) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(response);
      });
    });
    if (r1 && r1.text) return r1;

    // Attempt 2: inject content script, then retry
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["content.js"],
      });
    } catch {
      return null; // can't inject (e.g. chrome:// pages)
    }

    const r2 = await new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, { action: "extractText" }, (response) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(response);
      });
    });
    return (r2 && r2.text) ? r2 : null;
  }

  function showExtractError() {
    switchToTab("paste", "Couldn\u2019t extract text from this page. Try pasting it manually.");
    document.getElementById("btn-refresh-retry").classList.remove("hidden");
    document.getElementById("paste-area").focus();
  }

  // Read page button
  document.getElementById("btn-read-page").addEventListener("click", async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const response = await tryExtract(tab.id);
    if (!response) {
      showExtractError();
      return;
    }
    openReader(response.text, response.blocks, response.linkUrls);
  });

  // Refresh & Retry button
  document.getElementById("btn-refresh-retry").addEventListener("click", async () => {
    const btn = document.getElementById("btn-refresh-retry");
    btn.disabled = true;
    btn.textContent = "Reloading\u2026";

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    // Reload the tab and wait for it to finish
    await new Promise((resolve) => {
      const onUpdated = (tabId, changeInfo) => {
        if (tabId === tab.id && changeInfo.status === "complete") {
          chrome.tabs.onUpdated.removeListener(onUpdated);
          resolve();
        }
      };
      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs.reload(tab.id);
    });

    // Small delay for content script to initialize
    await new Promise((r) => setTimeout(r, 300));

    btn.textContent = "Extracting\u2026";
    const response = await tryExtract(tab.id);
    if (!response) {
      btn.disabled = false;
      btn.textContent = "Refresh & Retry";
      document.getElementById("paste-notice-text").textContent =
        "Still couldn’t extract text after reload. Try pasting it manually.";
      document.getElementById("paste-notice").classList.remove("hidden");
      document.getElementById("paste-area").focus();
      return;
    }
    openReader(response.text, response.blocks, response.linkUrls);
  });

  // Paste & Read button (on the Read tab) — reads clipboard and immediately opens reader
  document.getElementById("btn-paste-read").addEventListener("click", async () => {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // Clipboard API failed — try execCommand fallback
      const tmp = document.createElement("textarea");
      document.body.appendChild(tmp);
      tmp.focus();
      document.execCommand("paste");
      text = tmp.value;
      tmp.remove();
    }
    if (!text || !text.trim()) {
      switchToTab("paste");
      document.getElementById("paste-area").focus();
      return;
    }
    openReader(text.trim());
  });

  // Read paste button
  document.getElementById("btn-read-paste").addEventListener("click", () => {
    const text = document.getElementById("paste-area").value.trim();
    if (!text) {
      alert("Please paste some text first.");
      return;
    }
    openReader(text);
  });

  // Save settings
  document.getElementById("btn-save-settings").addEventListener("click", async () => {
    const s = gatherSettings();
    await saveSettings(s);
    const btn = document.getElementById("btn-save-settings");
    btn.textContent = "Saved!";
    applyPopupTheme(s);
    setTimeout(() => (btn.textContent = "Save"), 1200);
  });

  // Reset settings
  document.getElementById("btn-reset-settings").addEventListener("click", async () => {
    await saveSettings(DEFAULT_SETTINGS);
    populateSettings(DEFAULT_SETTINGS);
    const btn = document.getElementById("btn-reset-settings");
    btn.textContent = "Done!";
    applyPopupTheme(DEFAULT_SETTINGS);
    setTimeout(() => (btn.textContent = "Reset"), 1200);
  });

  // Keybinding capture
  document.querySelectorAll(".key-input").forEach((input) => {
    input.addEventListener("click", () => {
      input.classList.add("recording");
      input.value = "Press a key...";
      const handler = (e) => {
        e.preventDefault();
        e.stopPropagation();
        input.value = formatKey(e.key);
        input.dataset.key = e.key;
        input.classList.remove("recording");
        input.removeEventListener("keydown", handler);
      };
      input.addEventListener("keydown", handler);
    });
  });
});

function formatKey(key) {
  const names = {
    " ": "Space",
    ArrowLeft: "\u2190",
    ArrowRight: "\u2192",
    ArrowUp: "\u2191",
    ArrowDown: "\u2193",
    Enter: "Enter",
    Escape: "Esc",
  };
  return names[key] || key.toUpperCase();
}

function populateSettings(s) {
  const fields = [
    "wpm", "wpmStep", "rampUpWords",
    "commaDelayMultiplier", "periodDelayMultiplier",
    "semicolonDelayMultiplier", "colonDelayMultiplier",
    "paragraphDelayMultiplier", "emphasisDelayMultiplier",
    "headingDelayMultiplier", "headingPauseMs",
    "longWordExtraMs", "longWordThreshold", "targetWpm",
    "fontSize", "focusLineWidth", "focusLineHeight",
    "contextOpacity", "contextWords",
    "rampUpStartFraction", "windowWidth", "windowHeight",
    "resumeQuickMs", "resumeQuickFraction",
    "resumeMediumMs", "resumeMediumFraction",
  ];
  fields.forEach((f) => {
    const el = document.getElementById("s-" + f);
    if (el) el.value = s[f];
  });

  // Text inputs
  document.getElementById("s-fontFamily").value = s.fontFamily;

  // Color inputs
  ["orpColor", "textColor", "backgroundColor", "focusLineColor"].forEach((f) => {
    document.getElementById("s-" + f).value = s[f];
  });

  // Select / Checkboxes
  document.getElementById("s-darkMode").value = s.darkMode;
  document.getElementById("s-openInWindow").checked = s.openInWindow;
  document.getElementById("s-skipCitations").checked = !!s.skipCitations;

  // Key inputs
  const keyFields = [
    "keyPause", "keySlower", "keyFaster",
    "keyWordBack", "keyWordForward",
    "keyParagraphBack", "keyParagraphForward",
  ];
  keyFields.forEach((f) => {
    const el = document.getElementById("s-" + f);
    el.value = formatKey(s[f]);
    el.dataset.key = s[f];
  });
}

function gatherSettings() {
  const numFields = [
    "wpm", "wpmStep", "fontSize",
    "focusLineWidth", "focusLineHeight",
    "headingPauseMs", "longWordExtraMs", "longWordThreshold", "targetWpm", "contextWords",
    "rampUpWords", "windowWidth", "windowHeight",
    "resumeQuickMs", "resumeMediumMs",
  ];
  const floatFields = [
    "commaDelayMultiplier", "periodDelayMultiplier",
    "semicolonDelayMultiplier", "colonDelayMultiplier",
    "paragraphDelayMultiplier", "emphasisDelayMultiplier",
    "headingDelayMultiplier", "targetWpmRampMinutes",
    "contextOpacity", "rampUpStartFraction",
    "resumeQuickFraction", "resumeMediumFraction",
  ];
  const colorFields = ["orpColor", "textColor", "backgroundColor", "focusLineColor"];
  const keyFields = [
    "keyPause", "keySlower", "keyFaster",
    "keyWordBack", "keyWordForward",
    "keyParagraphBack", "keyParagraphForward",
  ];

  const s = {};
  numFields.forEach((f) => (s[f] = parseInt(document.getElementById("s-" + f).value, 10)));
  floatFields.forEach((f) => (s[f] = parseFloat(document.getElementById("s-" + f).value)));
  colorFields.forEach((f) => (s[f] = document.getElementById("s-" + f).value));
  keyFields.forEach((f) => (s[f] = document.getElementById("s-" + f).dataset.key || document.getElementById("s-" + f).value));
  s.fontFamily = document.getElementById("s-fontFamily").value;
  s.darkMode = document.getElementById("s-darkMode").value;
  s.openInWindow = document.getElementById("s-openInWindow").checked;
  s.skipCitations = document.getElementById("s-skipCitations").checked;

  // Carry over dark mode colors from defaults (or let user set them in future)
  s.darkTextColor = DEFAULT_SETTINGS.darkTextColor;
  s.darkBackgroundColor = DEFAULT_SETTINGS.darkBackgroundColor;
  s.darkOrpColor = DEFAULT_SETTINGS.darkOrpColor;
  s.darkFocusLineColor = DEFAULT_SETTINGS.darkFocusLineColor;

  return s;
}

function applyPopupTheme(s) {
  const mode = s.darkMode;
  let dark = false;
  if (mode === "dark" || mode === true) dark = true;
  else if (mode === "system") dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.body.classList.toggle("dark", dark);
}

async function openReader(text, blocks, linkUrls) {
  const s = await loadSettings();
  chrome.storage.local.set({ rsvpText: text, rsvpBlocks: blocks || null, rsvpLinkUrls: linkUrls || null }, () => {
    const url = chrome.runtime.getURL("reader.html");
    if (s.openInWindow) {
      chrome.windows.create({
        url,
        type: "popup",
        width: s.windowWidth,
        height: s.windowHeight,
        focused: true,
      });
    } else {
      chrome.tabs.create({ url });
    }
  });
}
