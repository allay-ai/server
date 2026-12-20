import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "@/locales/panel/en.json";
import es from "@/locales/panel/es.json";
import ru from "@/locales/panel/ru.json";

/**
 * The server panel speaks English, Russian, and Spanish (since 7.0, TASK-2.5): the browser's language first, then what
 * the reader picks, kept in this browser only. The Allay panel at /admin stays English.
 */
export const LANGUAGES = ["en", "ru", "es"] as const;
export type Language = (typeof LANGUAGES)[number];

const KEY = "allay-panel-language";

const stored = (): Language | null => {
  try {
    const value = localStorage.getItem(KEY);
    return LANGUAGES.includes(value as Language) ? (value as Language) : null;
  } catch {
    return null;
  }
};

const preferred = (): Language => {
  for (const tag of navigator.languages ?? [navigator.language]) {
    const base = tag.toLowerCase().split("-")[0] as Language;
    if (LANGUAGES.includes(base)) return base;
  }
  return "en";
};

export const setLanguage = async (language: Language) => {
  try {
    localStorage.setItem(KEY, language);
  } catch {
    // Private windows may refuse storage; the choice then lasts for this visit.
  }
  await i18n.changeLanguage(language);
};

i18n.on("languageChanged", (language) => {
  document.documentElement.lang = language;
  document.title = i18n.t("app.title");
});

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, ru: { translation: ru }, es: { translation: es } },
  lng: stored() ?? preferred(),
  fallbackLng: "en",
  // {{service}} is the backend's own address: allay.chat there, a copy's own domain elsewhere (TASK-2.7).
  interpolation: { escapeValue: false, defaultVariables: { service: window.location.host } },
  returnNull: false,
});

export default i18n;
