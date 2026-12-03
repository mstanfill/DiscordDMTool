// Opens the export page when the toolbar button is clicked, and once after
// installing so people can find it.
const api = globalThis.browser || globalThis.chrome;
const PAGE = api.runtime.getURL("app.html");

async function openApp() {
  const [existing] = await api.tabs.query({ url: PAGE });
  if (existing) {
    await api.tabs.update(existing.id, { active: true });
    await api.windows.update(existing.windowId, { focused: true });
  } else {
    await api.tabs.create({ url: PAGE });
  }
}

api.action.onClicked.addListener(openApp);
api.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") openApp();
});
