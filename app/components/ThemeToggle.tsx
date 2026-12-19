"use client";

import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/app/context/ThemeContext";

interface ThemeToggleProps {
  className?: string;
}

export function ThemeToggle({ className = "" }: ThemeToggleProps) {
  const { toggleTheme } = useTheme();

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label="Toggle color theme"
      title="Switch Dark / Light Cream Mode"
      className={`inline-flex items-center justify-center w-9 h-9 rounded-full border transition-all duration-300 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 bg-white/5 border-white/10 text-zinc-300 hover:text-white hover:border-accent/50 hover:bg-accent/10 light:bg-[#F3EDE3] light:border-[#DED4C6] light:text-[#37332E] light:hover:text-[#181613] light:hover:border-accent/50 light:hover:bg-[#EAE1D3] ${className}`}
    >
      <Sun className="w-4 h-4 light:hidden transition-transform duration-300" />
      <Moon className="w-4 h-4 hidden light:block transition-transform duration-300" />
    </button>
  );
}
