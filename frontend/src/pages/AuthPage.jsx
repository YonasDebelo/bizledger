import { useState } from "react";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import LanguageSwitcher from "../components/common/LanguageSwitcher";
import { useAuth } from "../context/AuthContext";
import { useI18n } from "../context/I18nContext";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function AuthPage() {
  const { login, register, registrationEnabled } = useAuth();
  const { t, tError } = useI18n();
  const [mode, setMode] = useState("login"); // "login" | "register"
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});

  const [loginForm, setLoginForm] = useState({
    email: "",
    password: "",
    remember_me: false,
  });

  const [registerForm, setRegisterForm] = useState({
    full_name: "",
    store_name: "",
    email: "",
    password: "",
  });

  function switchMode(nextMode) {
    setMode(nextMode);
    setServerError("");
    setFieldErrors({});
    setShowPassword(false);
  }

  function validateLogin() {
    const errors = {};
    if (!EMAIL_PATTERN.test(loginForm.email.trim())) {
      errors.email = t("auth.invalidEmail");
    }
    if (!loginForm.password) {
      errors.password = t("auth.passwordRequired");
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }

  function validateRegister() {
    const errors = {};
    if (!registerForm.full_name.trim()) {
      errors.full_name = t("auth.nameRequired");
    }
    if (!registerForm.store_name.trim()) {
      errors.store_name = t("auth.storeRequired");
    }
    if (!EMAIL_PATTERN.test(registerForm.email.trim())) {
      errors.email = t("auth.invalidEmail");
    }
    if (registerForm.password.length < 8) {
      errors.password = t("auth.passwordMin");
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }

  async function handleLoginSubmit(event) {
    event.preventDefault();
    setServerError("");
    if (!validateLogin()) return;

    setSubmitting(true);
    try {
      await login({
        email: loginForm.email.trim(),
        password: loginForm.password,
        remember_me: loginForm.remember_me,
      });
    } catch (err) {
      setServerError(err?.status === 401 ? t("auth.loginFailed") : tError(err, "auth.loginFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRegisterSubmit(event) {
    event.preventDefault();
    setServerError("");
    if (!validateRegister()) return;

    setSubmitting(true);
    try {
      await register({
        full_name: registerForm.full_name.trim(),
        store_name: registerForm.store_name.trim(),
        email: registerForm.email.trim(),
        password: registerForm.password,
      });
    } catch (err) {
      setServerError(tError(err, "auth.registerFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  function handleTabKeyDown(event) {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const nextMode = mode === "login" ? "register" : "login";
      switchMode(nextMode);
      const nextId = nextMode === "login" ? "tab-login" : "tab-register";
      document.getElementById(nextId)?.focus();
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4 py-8 gap-4">
      <div className="w-full max-w-[440px] flex justify-end">
        <LanguageSwitcher id="auth-language-select" />
      </div>

      <div className="w-full max-w-[440px] rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden">
        {registrationEnabled && (
        <div role="tablist" aria-label={t("auth.modeLabel")} className="grid grid-cols-2 border-b border-slate-200">
          <button
            type="button"
            role="tab"
            id="tab-login"
            aria-controls="auth-panel"
            aria-selected={mode === "login"}
            tabIndex={mode === "login" ? 0 : -1}
            onKeyDown={handleTabKeyDown}
            onClick={() => switchMode("login")}
            className={`min-h-[48px] py-3.5 text-sm font-semibold transition-colors border-b-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-blue ${
              mode === "login"
                ? "text-brand-navy border-brand-blue"
                : "text-slate-600 border-transparent hover:text-slate-800"
            }`}
          >
            {t("auth.loginTab")}
          </button>
          <button
            type="button"
            role="tab"
            id="tab-register"
            aria-controls="auth-panel"
            aria-selected={mode === "register"}
            tabIndex={mode === "register" ? 0 : -1}
            onKeyDown={handleTabKeyDown}
            onClick={() => switchMode("register")}
            className={`min-h-[48px] py-3.5 text-sm font-semibold transition-colors border-b-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-blue ${
              mode === "register"
                ? "text-brand-navy border-brand-blue"
                : "text-slate-600 border-transparent hover:text-slate-800"
            }`}
          >
            {t("auth.registerTab")}
          </button>
        </div>
        )}

        <div
          id="auth-panel"
          role="tabpanel"
          aria-labelledby={mode === "login" ? "tab-login" : "tab-register"}
          className="p-6 sm:p-8"
        >
          <div className="text-center mb-6">
            <h1 className="text-2xl font-bold tracking-tight text-brand-navy">{t("common.appName")}</h1>
            <p className="mt-1.5 text-sm text-slate-600">
              {mode === "login" ? t("auth.loginSubtitle") : t("auth.registerSubtitle")}
            </p>
          </div>

          {mode === "login" ? (
            <form onSubmit={handleLoginSubmit} noValidate className="space-y-4">
              <div>
                <label htmlFor="login-email" className="block text-sm font-medium text-slate-800 mb-1.5">
                  {t("auth.emailLabel")}
                </label>
                <input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  aria-invalid={Boolean(fieldErrors.email)}
                  aria-describedby={fieldErrors.email ? "login-email-error" : undefined}
                  value={loginForm.email}
                  onChange={(e) => {
                    setLoginForm({ ...loginForm, email: e.target.value });
                    if (fieldErrors.email) setFieldErrors({ ...fieldErrors, email: "" });
                    if (serverError) setServerError("");
                  }}
                  placeholder={t("auth.emailPlaceholder")}
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                    fieldErrors.email
                      ? "border-red-500 focus:border-red-500"
                      : "border-slate-300 focus:border-brand-blue"
                  }`}
                />
                {fieldErrors.email && (
                  <p id="login-email-error" role="alert" className="mt-1.5 text-xs text-red-600">
                    {fieldErrors.email}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="login-password" className="block text-sm font-medium text-slate-800 mb-1.5">
                  {t("auth.passwordLabel")}
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    aria-invalid={Boolean(fieldErrors.password || serverError)}
                    aria-describedby={
                      fieldErrors.password || serverError ? "login-password-error" : undefined
                    }
                    value={loginForm.password}
                    onChange={(e) => {
                      setLoginForm({ ...loginForm, password: e.target.value });
                      if (fieldErrors.password) setFieldErrors({ ...fieldErrors, password: "" });
                      if (serverError) setServerError("");
                    }}
                    placeholder={t("auth.passwordPlaceholder")}
                    className={`w-full rounded-xl border px-3.5 py-2.5 pr-12 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                      fieldErrors.password || serverError
                        ? "border-red-500 focus:border-red-500"
                        : "border-slate-300 focus:border-brand-blue"
                    }`}
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? t("auth.hidePassword") : t("auth.showPassword")}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex items-center justify-center w-11 text-slate-500 hover:text-slate-700 rounded-r-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {(fieldErrors.password || serverError) && (
                  <p id="login-password-error" role="alert" className="mt-1.5 text-xs text-red-600">
                    {fieldErrors.password || serverError}
                  </p>
                )}
              </div>

              <label className="min-h-[40px] inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={loginForm.remember_me}
                  onChange={(e) => setLoginForm({ ...loginForm, remember_me: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-brand-blue focus:ring-brand-blue"
                />
                <span>{t("auth.rememberMe")}</span>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 text-white font-semibold text-sm py-2.5 px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors flex items-center justify-center gap-2"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{t("auth.loginButton")}</span>
              </button>

              {registrationEnabled && (
                <>
                  <div className="relative py-1 flex items-center">
                    <div className="flex-grow border-t border-slate-200" />
                    <span className="px-3 text-xs text-slate-500">{t("common.or")}</span>
                    <div className="flex-grow border-t border-slate-200" />
                  </div>

                  <button
                    type="button"
                    onClick={() => switchMode("register")}
                    className="w-full rounded-xl border border-brand-blue text-brand-blue hover:bg-blue-50/60 font-semibold text-sm py-2.5 px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
                  >
                    {t("auth.registerButton")}
                  </button>
                </>
              )}
            </form>
          ) : (
            <form onSubmit={handleRegisterSubmit} noValidate className="space-y-4">
              <div>
                <label htmlFor="reg-name" className="block text-sm font-medium text-slate-800 mb-1.5">
                  {t("auth.nameLabel")}
                </label>
                <input
                  id="reg-name"
                  type="text"
                  autoComplete="name"
                  aria-invalid={Boolean(fieldErrors.full_name)}
                  aria-describedby={fieldErrors.full_name ? "reg-name-error" : undefined}
                  value={registerForm.full_name}
                  onChange={(e) => {
                    setRegisterForm({ ...registerForm, full_name: e.target.value });
                    if (fieldErrors.full_name) setFieldErrors({ ...fieldErrors, full_name: "" });
                  }}
                  placeholder={t("auth.namePlaceholder")}
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                    fieldErrors.full_name
                      ? "border-red-500 focus:border-red-500"
                      : "border-slate-300 focus:border-brand-blue"
                  }`}
                />
                {fieldErrors.full_name && (
                  <p id="reg-name-error" role="alert" className="mt-1.5 text-xs text-red-600">
                    {fieldErrors.full_name}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="reg-store" className="block text-sm font-medium text-slate-800 mb-1.5">
                  {t("auth.storeNameLabel")}
                </label>
                <input
                  id="reg-store"
                  type="text"
                  aria-invalid={Boolean(fieldErrors.store_name)}
                  aria-describedby={fieldErrors.store_name ? "reg-store-error" : undefined}
                  value={registerForm.store_name}
                  onChange={(e) => {
                    setRegisterForm({ ...registerForm, store_name: e.target.value });
                    if (fieldErrors.store_name) setFieldErrors({ ...fieldErrors, store_name: "" });
                  }}
                  placeholder={t("auth.storeNamePlaceholder")}
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                    fieldErrors.store_name
                      ? "border-red-500 focus:border-red-500"
                      : "border-slate-300 focus:border-brand-blue"
                  }`}
                />
                {fieldErrors.store_name && (
                  <p id="reg-store-error" role="alert" className="mt-1.5 text-xs text-red-600">
                    {fieldErrors.store_name}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="reg-email" className="block text-sm font-medium text-slate-800 mb-1.5">
                  {t("auth.emailLabel")}
                </label>
                <input
                  id="reg-email"
                  type="email"
                  autoComplete="email"
                  aria-invalid={Boolean(fieldErrors.email)}
                  aria-describedby={fieldErrors.email ? "reg-email-error" : undefined}
                  value={registerForm.email}
                  onChange={(e) => {
                    setRegisterForm({ ...registerForm, email: e.target.value });
                    if (fieldErrors.email) setFieldErrors({ ...fieldErrors, email: "" });
                  }}
                  placeholder={t("auth.emailPlaceholder")}
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                    fieldErrors.email
                      ? "border-red-500 focus:border-red-500"
                      : "border-slate-300 focus:border-brand-blue"
                  }`}
                />
                {fieldErrors.email && (
                  <p id="reg-email-error" role="alert" className="mt-1.5 text-xs text-red-600">
                    {fieldErrors.email}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="reg-password" className="block text-sm font-medium text-slate-800 mb-1.5">
                  {t("auth.passwordLabel")}
                </label>
                <div className="relative">
                  <input
                    id="reg-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    aria-invalid={Boolean(fieldErrors.password)}
                    aria-describedby={fieldErrors.password ? "reg-password-error" : undefined}
                    value={registerForm.password}
                    onChange={(e) => {
                      setRegisterForm({ ...registerForm, password: e.target.value });
                      if (fieldErrors.password) setFieldErrors({ ...fieldErrors, password: "" });
                    }}
                    placeholder={t("auth.newPasswordPlaceholder")}
                    className={`w-full rounded-xl border px-3.5 py-2.5 pr-12 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                      fieldErrors.password
                        ? "border-red-500 focus:border-red-500"
                        : "border-slate-300 focus:border-brand-blue"
                    }`}
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? t("auth.hidePassword") : t("auth.showPassword")}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex items-center justify-center w-11 text-slate-500 hover:text-slate-700 rounded-r-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {fieldErrors.password && (
                  <p id="reg-password-error" role="alert" className="mt-1.5 text-xs text-red-600">
                    {fieldErrors.password}
                  </p>
                )}
              </div>

              {serverError && (
                <p role="alert" className="text-xs text-red-600">
                  {serverError}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 text-white font-semibold text-sm py-2.5 px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors flex items-center justify-center gap-2"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{t("auth.registerButton")}</span>
              </button>

              <p className="text-center text-sm text-slate-600 pt-1">
                {t("auth.alreadyHaveAccount")}{" "}
                <button
                  type="button"
                  onClick={() => switchMode("login")}
                  className="font-medium text-brand-blue hover:underline py-1.5 px-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
                >
                  {t("auth.loginButton")}
                </button>
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
