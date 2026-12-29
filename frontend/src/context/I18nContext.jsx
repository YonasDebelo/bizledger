import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  getLanguageMeta,
  normalizeLanguage,
  readStoredLanguage,
  translate,
  translateApiError,
  writeStoredLanguage,
} from "../i18n/index.js";
import { formatBusinessDate, formatCurrency, formatTime12h } from "../utils/formatters.js";

const I18nContext = createContext(null);

export function I18nProvider({ children }) {
  const [language, setLanguageState] = useState(() => readStoredLanguage());

  useEffect(() => {
    const meta = getLanguageMeta(language);
    if (typeof document !== "undefined") {
      document.documentElement.lang = meta.htmlLang;
    }
  }, [language]);

  const setLanguage = useCallback((nextLang) => {
    const normalized = normalizeLanguage(nextLang);
    setLanguageState(normalized);
    writeStoredLanguage(normalized);
    if (typeof document !== "undefined") {
      document.documentElement.lang = getLanguageMeta(normalized).htmlLang;
    }
  }, []);

  const t = useCallback(
    (key, params) => translate(language, key, params),
    [language]
  );

  const tError = useCallback(
    (err, fallbackKey = "errors.generic") => translateApiError(language, err, fallbackKey),
    [language]
  );

  const formatDate = useCallback(
    (isoDate) => {
      // Keep Gregorian calendar across all languages; format clearly in locale when supported.
      if (language === "en") return formatBusinessDate(isoDate);
      if (typeof isoDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
        return isoDate ?? "";
      }
      const [y, m, d] = isoDate.split("-").map(Number);
      const localDate = new Date(y, m - 1, d);
      if (localDate.getFullYear() !== y || localDate.getMonth() !== m - 1 || localDate.getDate() !== d) {
        return isoDate;
      }
      try {
        return localDate.toLocaleDateString(getLanguageMeta(language).locale, {
          month: "short",
          day: "numeric",
          year: "numeric",
          calendar: "gregory",
        });
      } catch {
        return formatBusinessDate(isoDate);
      }
    },
    [language]
  );

  const value = useMemo(
    () => ({
      language,
      setLanguage,
      t,
      tError,
      formatDate,
      formatTime: formatTime12h,
      formatMoney: formatCurrency,
    }),
    [language, setLanguage, t, tError, formatDate]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used inside an I18nProvider");
  }
  return ctx;
}
