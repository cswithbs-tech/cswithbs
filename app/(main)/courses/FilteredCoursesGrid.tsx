"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import {
  BookOpen,
  Code,
  Database,
  Server,
  Terminal,
  Network,
  Cpu,
  FileText,
  ChevronRight,
  Search,
  SlidersHorizontal,
  ArrowDownAZ,
} from "lucide-react";
import { getSubjectBadgeStyle } from "@/lib/theme-colors";

// Map string icons to Lucide components
const iconMap: Record<string, any> = {
  Database,
  Server,
  Code,
  Terminal,
  Network,
  Cpu,
  BookOpen,
  FileText,
};

const LEVELS = ["All", "Beginner", "Intermediate", "Advanced"] as const;
type Level = (typeof LEVELS)[number];
type SortOption = "newest" | "popular" | "az" | "za";

const TAG_COLORS = [
  "text-blue-400 light:text-blue-700 bg-blue-500/10 border-blue-500/20",
  "text-purple-400 light:text-purple-700 bg-purple-500/10 border-purple-500/20",
  "text-teal-400 light:text-teal-700 bg-teal-500/10 border-teal-500/20",
  "text-indigo-400 light:text-indigo-700 bg-indigo-500/10 border-indigo-500/20",
  "text-fuchsia-400 light:text-fuchsia-700 bg-fuchsia-500/10 border-fuchsia-500/20",
  "text-sky-400 light:text-sky-700 bg-sky-500/10 border-sky-500/20",
];

const getTagColor = (tag: string) => {
  let hash = 0;
  for (let i = 0; i < tag.length; i++) {
    hash = tag.charCodeAt(i) + ((hash << 5) - hash);
  }
  return TAG_COLORS[Math.abs(hash) % TAG_COLORS.length];
};

interface CourseCardProps {
  course: any;
}

function CourseCard({ course }: CourseCardProps) {
  const Icon = course.icon && iconMap[course.icon] ? iconMap[course.icon] : BookOpen;
  const accentColor = course.color || "#E2C6B9";

  const isNew = course.createdAt 
    ? (new Date().getTime() - new Date(course.createdAt).getTime()) / (1000 * 60 * 60 * 24) <= 7
    : false;

  let levelColor = "text-zinc-400 light:text-muted bg-white/5 light:bg-surface-elevated border-white/10 light:border-border";
  if (course.level === "Beginner") levelColor = "text-emerald-400 light:text-emerald-700 bg-emerald-500/10 border-emerald-500/20";
  if (course.level === "Intermediate") levelColor = "text-amber-400 light:text-amber-700 bg-amber-500/10 border-amber-500/20";
  if (course.level === "Advanced") levelColor = "text-[#ff0000] light:text-red-700 bg-[#ff0000]/15 light:bg-red-500/10 border-[#ff0000]/30 shadow-[0_0_10px_rgba(255,0,0,0.15)] light:shadow-none";

  return (
    <Link href={`/courses/${course.slug}`} className="group block h-full">
      <div
        className="relative h-full flex flex-col rounded-2xl border border-white/10 light:border-border bg-white/[0.02] light:bg-card light:shadow-sm backdrop-blur-sm overflow-hidden transition-all duration-300 hover:-translate-y-1 hover:border-white/20 light:hover:border-accent/40 light:hover:shadow-md"
        style={{
          ...getSubjectBadgeStyle(accentColor),
          boxShadow: "0 0 0 0 transparent",
        }}
        onMouseEnter={(e) => {
          (e.currentTarget as HTMLDivElement).style.boxShadow = `0 20px 60px -10px ${accentColor}22`;
        }}
        onMouseLeave={(e) => {
          (e.currentTarget as HTMLDivElement).style.boxShadow = "0 0 0 0 transparent";
        }}
      >
        {/* Left accent bar */}
        <div className="accent-bar-bg absolute left-0 top-0 bottom-0 w-[3px] rounded-l-2xl z-20" />

        {/* NEW Badge */}
        {isNew && (
          <div className="absolute top-0 right-0 z-30">
            <div className="bg-accent text-black light:text-accent-foreground text-[10px] font-black px-3 py-1 tracking-wider uppercase rounded-bl-xl shadow-[0_0_15px_rgba(var(--color-accent),0.5)] flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-black light:bg-accent-foreground animate-pulse" /> NEW
            </div>
          </div>
        )}

        {/* Cover image or gradient placeholder */}
        <div className="relative w-full aspect-[16/9] shrink-0 overflow-hidden bg-[#0d0d0d] light:bg-surface-elevated">
          {course.coverImage ? (
            <img
              src={course.coverImage}
              alt={course.name}
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-700"
            />
          ) : (
            <div className="course-placeholder-bg w-full h-full">
              {/* Decorative grid */}
              <div className="course-placeholder-grid absolute inset-0 opacity-[0.06] light:opacity-[0.09]" />
              <div className="absolute inset-0 flex items-center justify-center">
                <Icon className="accent-icon-color w-16 h-16 opacity-10 light:opacity-20" />
              </div>
            </div>
          )}
          {/* Dark gradient overlay (hidden in Light Mode for crisp cover images) */}
          {course.coverImage && (
            <div className="absolute inset-0 bg-gradient-to-t from-[#0d0d0d] via-transparent to-transparent light:hidden" />
          )}
        </div>

        {/* Card body */}
        <div className="flex flex-col flex-1 p-6">
          {/* Icon + Name */}
          <div className="flex items-start gap-3 mb-3">
            <div
              className="w-10 h-10 rounded-xl shrink-0 flex items-center justify-center border group-hover:scale-110 transition-transform duration-300"
              style={{
                backgroundColor: `${accentColor}10`,
                borderColor: `${accentColor}25`,
              }}
            >
              <Icon className="w-5 h-5" style={{ color: accentColor }} />
            </div>
            <h3 className="text-lg font-bold text-white light:text-foreground leading-tight font-display group-hover:text-white light:group-hover:text-accent transition-colors pt-1">
              {course.name}
            </h3>
          </div>

          {/* Description */}
          <p className="text-sm text-zinc-500 light:text-muted leading-relaxed mb-auto line-clamp-2">
            {course.description || "Explore comprehensive notes and chapters for this subject."}
          </p>

          {/* Tags and Alignments */}
          <div className="flex flex-wrap gap-1.5 mt-3">
            {course.level && course.level !== "All Levels" && (
              <span className={`px-2 py-0.5 border text-xs rounded-md font-medium ${levelColor}`}>
                {course.level}
              </span>
            )}
            {course.alignments && course.alignments.slice(0, 2).map((tag: string, i: number) => (
              <span
                key={i}
                className={`px-2 py-0.5 border text-xs rounded-md font-medium ${getTagColor(tag)}`}
              >
                {tag}
              </span>
            ))}
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-white/5 light:border-border" />

          {/* Footer stats + CTA */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3 font-mono text-xs text-zinc-500 light:text-muted">
              <span className="flex items-center gap-1">
                <BookOpen className="w-3.5 h-3.5" />
                {course.chapterCount} {course.chapterCount === 1 ? "Chapter" : "Chapters"}
              </span>
              <span className="w-1 h-1 rounded-full bg-zinc-700 light:bg-border" />
              <span className="flex items-center gap-1">
                <FileText className="w-3.5 h-3.5" />
                {course.noteCount} Notes
              </span>
            </div>
            <div
              className="flex items-center gap-1 text-xs font-bold transition-all group-hover:gap-2"
              style={{ color: accentColor }}
            >
              Explore
              <ChevronRight className="w-3.5 h-3.5" />
            </div>
          </div>
        </div>
      </div>
    </Link>
  );
}

interface FilteredCoursesGridProps {
  courses: any[];
  hideFilters?: boolean;
  limit?: number;
}

export function FilteredCoursesGrid({ courses, hideFilters = false, limit }: FilteredCoursesGridProps) {
  const [activeLevel, setActiveLevel] = useState<Level>("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<SortOption>("newest");

  const filtered = useMemo(() => {
    // 1. Filter
    let result = courses.filter((c) => {
      const matchesLevel =
        activeLevel === "All" ||
        c.level === activeLevel;
      const matchesSearch =
        searchQuery === "" ||
        c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (c.description || "").toLowerCase().includes(searchQuery.toLowerCase());
      return matchesLevel && matchesSearch;
    });

    // 2. Sort
    result.sort((a, b) => {
      if (sortBy === "az") {
        return a.name.localeCompare(b.name);
      } else if (sortBy === "za") {
        return b.name.localeCompare(a.name);
      } else if (sortBy === "popular") {
        // Industry Standard: "Popular" or "Comprehensive" implies highest volume of content if we lack tracking data
        const aScore = (a.chapterCount || 0) + (a.noteCount || 0);
        const bScore = (b.chapterCount || 0) + (b.noteCount || 0);
        return bScore - aScore;
      } else {
        // newest (default)
        const dateA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const dateB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return dateB - dateA;
      }
    });

    // 3. Limit
    if (limit && limit > 0) {
      result = result.slice(0, limit);
    }
    return result;
  }, [courses, activeLevel, searchQuery, sortBy, limit]);

  return (
    <div>
      {/* Filter + Search bar */}
      {!hideFilters && (
      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 mb-10">
        {/* Filter tabs */}
        <div className="flex items-center gap-2 p-1 bg-white/[0.03] light:bg-card border border-white/10 light:border-border rounded-full">
          {LEVELS.map((level) => (
            <button
              key={level}
              onClick={() => setActiveLevel(level)}
              className={`px-4 py-1.5 rounded-full text-sm font-medium transition-all duration-200 cursor-pointer ${
                activeLevel === level
                  ? "bg-accent text-accent-foreground shadow-sm"
                  : "text-zinc-500 light:text-muted hover:text-zinc-200 light:hover:text-foreground"
              }`}
            >
              {level}
            </button>
          ))}
        </div>

        {/* Search input */}
        <div className="relative flex-1 w-full sm:max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 light:text-muted" />
          <input
            type="text"
            placeholder="Search subjects..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-4 py-2 bg-white/[0.03] light:bg-card border border-white/10 light:border-border rounded-full text-sm text-white light:text-foreground placeholder-zinc-600 light:placeholder:text-muted focus:outline-none focus:border-accent/50 transition-colors"
          />
        </div>

        {/* Sort Dropdown */}
        <div className="relative shrink-0">
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
            className="appearance-none bg-white/[0.03] light:bg-card border border-white/10 light:border-border rounded-full text-sm text-zinc-300 light:text-foreground pl-4 pr-10 py-2 focus:outline-none focus:border-accent/50 transition-colors cursor-pointer"
          >
            <option value="newest" className="bg-[#0d0d0d] light:bg-card light:text-foreground">Recently Added</option>
            <option value="popular" className="bg-[#0d0d0d] light:bg-card light:text-foreground">Most Comprehensive</option>
            <option value="az" className="bg-[#0d0d0d] light:bg-card light:text-foreground">Alphabetical (A-Z)</option>
            <option value="za" className="bg-[#0d0d0d] light:bg-card light:text-foreground">Alphabetical (Z-A)</option>
          </select>
          <ArrowDownAZ className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500 light:text-muted pointer-events-none" />
        </div>

        {/* Results count */}
        <p className="text-xs text-zinc-600 light:text-muted font-mono ml-auto shrink-0 hidden lg:block">
          {filtered.length} {filtered.length === 1 ? "subject" : "subjects"} found
        </p>
      </div>
      )}

      {/* Grid */}
      {filtered.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {filtered.map((course: any) => (
            <CourseCard key={course._id} course={course} />
          ))}
        </div>
      ) : (
        <div className="py-24 text-center border border-dashed border-white/10 light:border-border rounded-2xl flex flex-col items-center gap-4">
          <SlidersHorizontal className="w-10 h-10 text-zinc-700 light:text-muted" />
          <p className="text-zinc-500 light:text-muted text-sm">
            No subjects match your filters.{" "}
            <button
              onClick={() => { setActiveLevel("All"); setSearchQuery(""); }}
              className="text-accent hover:underline"
            >
              Clear filters
            </button>
          </p>
        </div>
      )}
    </div>
  );
}
