import { useState } from "react";
import { Moon, SunMedium } from "lucide-react";

export type ThemePreference = "system" | "light" | "dark";

function isDarkTheme(theme: ThemePreference): boolean {
  return theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

export function setThemePreference(theme: ThemePreference): void {
  localStorage.setItem("my-checklist-theme", theme);
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", isDarkTheme(theme) ? "#15171b" : "#f4f5f8");
}

export function ThemeQuickToggle() {
  const [theme, setTheme] = useState<ThemePreference>(() => (localStorage.getItem("my-checklist-theme") as ThemePreference | null) ?? "system");
  const dark = isDarkTheme(theme);

  function toggle() {
    const next: ThemePreference = dark ? "light" : "dark";
    setTheme(next);
    setThemePreference(next);
  }

  return (
    <button className="theme-toggle" type="button" onClick={toggle} title={dark ? "切换为浅色模式" : "切换为深色模式"} aria-label={dark ? "切换为浅色模式" : "切换为深色模式"}>
      {dark ? <SunMedium size={18} /> : <Moon size={18} />}
    </button>
  );
}
