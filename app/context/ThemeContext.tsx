"use client";

import React, { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";

export type ThemeMode = "dark" | "light";

interface ThemeContextValue {
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  isPublicRoute: boolean;
}

const STORAGE_KEY = "cswithbs_theme_v2";
const THEME_EVENT = "cswithbs-theme-change";

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

function isAdminOrHubPath(pathname: string | null): boolean {
  if (!pathname) return false;
  return pathname.startsWith("/admin") || pathname.startsWith("/writers-hub");
}

function subscribeTheme(callback: () => void): () => void {
  const handleStorage = (e: StorageEvent) => {
    if (!e.key || e.key === STORAGE_KEY) callback();
  };
  window.addEventListener("storage", handleStorage);
  window.addEventListener(THEME_EVENT, callback);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(THEME_EVENT, callback);
  };
}

function getThemeSnapshot(): ThemeMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function getServerThemeSnapshot(): ThemeMode {
  return "light";
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isPublicRoute = !isAdminOrHubPath(pathname);

  const storedTheme = useSyncExternalStore(
    subscribeTheme,
    getThemeSnapshot,
    getServerThemeSnapshot
  );

  // Keep <html data-theme="..."> synced; lock /admin and /writers-hub to dark
  useEffect(() => {
    const effectiveTheme: ThemeMode = isPublicRoute ? storedTheme : "dark";
    document.documentElement.dataset.theme = effectiveTheme;
  }, [storedTheme, isPublicRoute]);

  const setTheme = (next: ThemeMode) => {
    try {
      localStorage.setItem(STORAGE_KEY, next);
      window.dispatchEvent(new Event(THEME_EVENT));
    } catch {
      // Ignore storage access errors
    }
  };

  const toggleTheme = () => {
    setTheme(storedTheme === "dark" ? "light" : "dark");
  };

  return (
    <ThemeContext.Provider
      value={{
        theme: isPublicRoute ? storedTheme : "dark",
        setTheme,
        toggleTheme,
        isPublicRoute,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return ctx;
}
