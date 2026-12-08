import "./app/tokens.css";
import "./app/app.css";
import { loadPreferences, resolveTheme } from "./lib/prefs";
import { mountDesk } from "./desk/DeskApp";

const preferences = loadPreferences();
document.documentElement.dataset.theme = resolveTheme(preferences.theme, window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
document.documentElement.lang = preferences.language === "zh" ? "zh-CN" : "en";

const root = document.getElementById("root");
// The single-page Meridian desk is the sole entry: legacy ?page= deep links are mapped
// to the matching desk drawer by searchDrawer() rather than booting the retired console.
if (root) {
  mountDesk(root);
}
