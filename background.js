importScripts("settings.js");

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "nova-reader-selection",
    title: "Read with Nova Reader",
    contexts: ["selection"],
  });
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== "nova-reader-selection") return;
  const text = info.selectionText || "";
  if (!text.trim()) return;

  const s = await loadSettings();
  chrome.storage.local.set({ rsvpText: text, rsvpBlocks: null }, () => {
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
});
