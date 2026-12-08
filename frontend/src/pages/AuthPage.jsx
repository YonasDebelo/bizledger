import { useState } from "react";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useAuth } from "../context/AuthContext";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function AuthPage() {
  const { login, register } = useAuth();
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
      errors.email = "Please enter a valid email address.";
    }
    if (!loginForm.password) {
      errors.password = "Please enter your password.";
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }

  function validateRegister() {
    const errors = {};
    if (!registerForm.full_name.trim()) {
      errors.full_name = "Please enter your name.";
    }
    if (!registerForm.store_name.trim()) {
      errors.store_name = "Please enter your store name.";
    }
    if (!EMAIL_PATTERN.test(registerForm.email.trim())) {
      errors.email = "Please enter a valid email address.";
    }
    if (registerForm.password.length < 8) {
      errors.password = "Password must be at least 8 characters.";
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
      setServerError(err.message || "Incorrect email or password. Please try again.");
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
      setServerError(err.message || "Unable to create account. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-[440px] rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden">
        {/* Top Tab Bar matching Pages 7–10 & 14 */}
        <div role="tablist" aria-label="Authentication mode" className="grid grid-cols-2 border-b border-slate-200">
          <button
            type="button"
            role="tab"
            id="tab-login"
            aria-selected={mode === "login"}
            onClick={() => switchMode("login")}
            className={`py-4 text-sm font-semibold transition-colors border-b-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-blue ${
              mode === "login"
                ? "text-brand-navy border-brand-blue"
                : "text-slate-600 border-transparent hover:text-slate-800"
            }`}
          >
            Login
          </button>
          <button
            type="button"
            role="tab"
            id="tab-register"
            aria-selected={mode === "register"}
            onClick={() => switchMode("register")}
            className={`py-4 text-sm font-semibold transition-colors border-b-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-blue ${
              mode === "register"
                ? "text-brand-navy border-brand-blue"
                : "text-slate-600 border-transparent hover:text-slate-800"
            }`}
          >
            Create account
          </button>
        </div>

        <div className="p-7 sm:p-8">
          <div className="text-center mb-6">
            <h1 className="text-2xl font-bold tracking-tight text-brand-navy">BizLedger</h1>
            <p className="mt-1.5 text-sm text-slate-600">
              {mode === "login"
                ? "Sign in to continue to your account"
                : "Create your store account"}
            </p>
          </div>

          {mode === "login" ? (
            <form onSubmit={handleLoginSubmit} noValidate className="space-y-4">
              <div>
                <label htmlFor="login-email" className="block text-sm font-medium text-slate-800 mb-1.5">
                  Email address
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
                  }}
                  placeholder="you@example.com"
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
                  Password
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
                    }}
                    placeholder="Enter your password"
                    className={`w-full rounded-xl border px-3.5 py-2.5 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                      fieldErrors.password || serverError
                        ? "border-red-500 focus:border-red-500"
                        : "border-slate-300 focus:border-brand-blue"
                    }`}
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex items-center pr-3 text-slate-500 hover:text-slate-700 rounded-r-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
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

              <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={loginForm.remember_me}
                  onChange={(e) => setLoginForm({ ...loginForm, remember_me: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-brand-blue focus:ring-brand-blue"
                />
                <span>Remember me</span>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-brand-blue hover:bg-brand-blueHover disabled:opacity-60 text-white font-semibold text-sm py-2.5 px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue focus-visible:ring-offset-2 transition-colors flex items-center justify-center gap-2"
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Log in</span>
              </button>

              <div className="relative py-1 flex items-center">
                <div className="flex-grow border-t border-slate-200" />
                <span className="px-3 text-xs text-slate-500">or</span>
                <div className="flex-grow border-t border-slate-200" />
              </div>

              <button
                type="button"
                onClick={() => switchMode("register")}
                className="w-full rounded-xl border border-brand-blue text-brand-blue hover:bg-blue-50/60 font-semibold text-sm py-2.5 px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue transition-colors"
              >
                Create account
              </button>
            </form>
          ) : (
            <form onSubmit={handleRegisterSubmit} noValidate className="space-y-4">
              <div>
                <label htmlFor="reg-name" className="block text-sm font-medium text-slate-800 mb-1.5">
                  Your name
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
                  placeholder="Abebe Bikila"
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
                  Store name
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
                  placeholder="Main Store"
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
                  Email address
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
                  placeholder="you@example.com"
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
                  Password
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
                    placeholder="At least 8 characters"
                    className={`w-full rounded-xl border px-3.5 py-2.5 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-blue/20 ${
                      fieldErrors.password
                        ? "border-red-500 focus:border-red-500"
                        : "border-slate-300 focus:border-brand-blue"
                    }`}
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute inset-y-0 right-0 flex items-center pr-3 text-slate-500 hover:text-slate-700 rounded-r-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-blue"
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
                <span>Create account</span>
              </button>

              <p className="text-center text-sm text-slate-600 pt-1">
                Already have an account?{" "}
                <button
                  type="button"
                  onClick={() => switchMode("login")}
                  className="font-medium text-brand-blue hover:underline"
                >
                  Log in
                </button>
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
