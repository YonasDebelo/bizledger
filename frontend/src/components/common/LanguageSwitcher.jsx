import { Globe } from "lucide-react";
import { useI18n } from "../../context/I18nContext";
import { SUPPORTED_LANGUAGES } from "../../i18n";

export default function LanguageSwitcher({ compact = false, id = "app-language-select" }) {
  const { language, setLanguage, t } = useI18n();

  return (
    <div className="inline-flex items-center gap-1.5 min-w-0">
      <Globe className="h-4 w-4 text-slate-500 shrink-0" aria-hidden="true" />
      <label htmlFor={id} className="sr-only">
        {t("common.selectLanguage")}
      </label>
      <select
        id={id}
        value={language}
        aria-label={t("common.selectLanguage")}
        onChange={(e) => setLanguage(e.target.value)}
        className={`rounded-xl border border-slate-200 bg-white text-slate-700 font-medium hover:border-slate-300 focus:outline-none focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20 cursor-pointer ${
          compact
            ? "min-h-[38px] px-2 py-1 text-xs max-w-[118px]"
            : "min-h-[40px] px-2.5 py-1.5 text-xs sm:text-sm"
        }`}
      >
        {SUPPORTED_LANGUAGES.map((lang) => (
          <option key={lang.code} value={lang.code}>
            {lang.nativeLabel}
          </option>
        ))}
      </select>
    </div>
  );
}
