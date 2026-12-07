import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../api";
import { errorMessage } from "../errors";
import type { SiteConfig, User } from "../types";
import { LanguageSwitcher } from "../LanguageSwitcher";
import { SiteFooter, SiteLogo } from "./SiteChrome";

export function ChangePassword({ site, user, onChanged }: { site: SiteConfig; user: User; onChanged: (user: User) => void }) {
  const { t } = useTranslation();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (newPassword !== confirm) return setError(t("auth.mismatch"));
    if (newPassword.length < site.minPasswordLength) return setError(t("auth.passwordMinimum", { count: site.minPasswordLength }));
    try {
      await api("/api/me/password", { method: "PUT", body: JSON.stringify({ currentPassword, newPassword }) });
      onChanged({ ...user, mustChangePassword: false });
    } catch (e) { setError(errorMessage(e)); }
  };
  return <main className="login-page"><LanguageSwitcher /><form className="login-card" onSubmit={submit}>
    <SiteLogo siteName={site.siteName} auth /><h1 className="sr-only">{site.siteName}</h1><p className="muted">{t("auth.firstLogin")}</p>
    <label>{t("auth.currentPassword")}<input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} /></label>
    <label>{t("auth.newPassword")}<input type="password" minLength={site.minPasswordLength} autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} /><small className="field-hint">{t("auth.passwordMinimum", { count: site.minPasswordLength })}</small></label>
    <label>{t("auth.confirmPassword")}<input type="password" minLength={site.minPasswordLength} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
    {error && <p className="error">{error}</p>}<button className="primary">{t("auth.updatePassword")}</button>
  </form><SiteFooter /></main>;
}
export function Login({ site, onLogin }: { site: SiteConfig; onLogin: (user: User) => void }) {
  const [registering, setRegistering] = useState(false);
  return registering
    ? <Register site={site} onRegistered={onLogin} onBack={() => setRegistering(false)} />
    : <LoginForm site={site} onLogin={onLogin} onRegister={() => setRegistering(true)} />;
}

function LoginForm({ site, onLogin, onRegister }: { site: SiteConfig; onLogin: (user: User) => void; onRegister: () => void }) {
  const { t } = useTranslation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    try {
      const result = await api<{ user: User }>("/api/auth/login", {
        method: "POST", body: JSON.stringify({ username, password }), suppressSessionExpired: true
      });
      onLogin(result.user);
    } catch (err) { setError(errorMessage(err)); }
  };
  return <main className="login-page"><LanguageSwitcher />
    <form className="login-card" onSubmit={submit}>
      <SiteLogo siteName={site.siteName} auth />
      <h1 className="sr-only">{site.siteName}</h1>
      <p className="muted">{t("auth.tagline")}</p>
      <label>{t("auth.username")}<input autoFocus value={username} onChange={(e) => setUsername(e.target.value)} /></label>
      <label>{t("auth.password")}<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
      {error && <p className="error">{error}</p>}
      <button className="primary" type="submit">{t("auth.login")}</button>
      <div className="auth-switch"><span>{t("auth.noAccount")}</span><button type="button" onClick={onRegister}>{t("auth.register")}</button></div>
      {site.adminEmail && <small className="support">{t("auth.contact", { email: site.adminEmail })}</small>}
    </form><SiteFooter />
  </main>;
}

function Register({ site, onRegistered, onBack }: { site: SiteConfig; onRegistered: (user: User) => void; onBack: () => void }) {
  const { t } = useTranslation();
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    if (password !== confirm) return setError(t("auth.mismatch"));
    if (password.length < site.minPasswordLength) return setError(t("auth.passwordMinimum", { count: site.minPasswordLength }));
    setSubmitting(true);
    try {
      const result = await api<{ user: User }>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({ username, displayName, password }),
        suppressSessionExpired: true
      });
      onRegistered(result.user);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };
  return <main className="login-page"><LanguageSwitcher />
    <form className="login-card" onSubmit={submit}>
      <SiteLogo siteName={site.siteName} auth />
      <h1 className="sr-only">{site.siteName}</h1>
      <p className="muted">{t("auth.registerTagline")}</p>
      <label>{t("auth.username")}<input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} /></label>
      <label>{t("auth.displayName")}<input autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} /></label>
      <label>{t("auth.password")}<input type="password" minLength={site.minPasswordLength} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /><small className="field-hint">{t("auth.passwordMinimum", { count: site.minPasswordLength })}</small></label>
      <label>{t("auth.confirmPassword")}<input type="password" minLength={site.minPasswordLength} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
      {error && <p className="error">{error}</p>}
      <button className="primary" type="submit" disabled={submitting}>{submitting ? t("auth.registering") : t("auth.register")}</button>
      <div className="auth-switch"><span>{t("auth.haveAccount")}</span><button type="button" onClick={onBack}>{t("auth.backToLogin")}</button></div>
    </form><SiteFooter /></main>;
}
