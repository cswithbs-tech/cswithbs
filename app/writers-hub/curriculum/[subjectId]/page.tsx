"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { 
  ArrowLeft, 
  BookOpen, 
  Plus, 
  Trash2, 
  FileText, 
  Settings, 
  Edit3,
  X,
  Link as LinkIcon,
  Download,
  Search,
  AlertTriangle,
  RefreshCw
} from "lucide-react";
import { useToast } from "@/app/context/ToastContext";
import { ConfirmDialog } from "@/app/components/ui/ConfirmDialog";
import {
  buildCourseOutline,
  findDuplicateOrders,
  type OutlineChapterInput,
  type OutlineNoteInput,
} from "@/lib/course-outline";

export default function SubjectCurriculumPage() {
  const params = useParams();
  const router = useRouter();
  const subjectId = params?.subjectId as string;
  const { showToast } = useToast();
  const { data: session } = useSession();

  const [subject, setSubject] = useState<any>(null);
  const [chapters, setChapters] = useState<any[]>([]);
  const [notes, setNotes] = useState<OutlineNoteInput[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>("");
  const [datasetChanged, setDatasetChanged] = useState(false);
  const [searchFilter, setSearchFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "draft" | "scheduled" | "published">("all");
  const abortRef = useRef<AbortController | null>(null);

  // States for Subject Settings (Update)
  const [showSubjectSettings, setShowSubjectSettings] = useState(false);
  const [subjectForm, setSubjectForm] = useState({
    name: "",
    description: "",
    level: "All Levels",
    alignments: "",
    coverImage: "",
    isRestricted: undefined as boolean | undefined,
    status: "published" as "published" | "draft",
  });
  const [updatingSubject, setUpdatingSubject] = useState(false);

  // States for Chapter Creation
  const [showChapterForm, setShowChapterForm] = useState(false);
  const [chapterForm, setChapterForm] = useState({ name: "", order: 1, description: "" });
  const [creatingChapter, setCreatingChapter] = useState(false);

  // States for Chapter Editing
  const [editingChapterId, setEditingChapterId] = useState<string | null>(null);
  const [editChapterForm, setEditChapterForm] = useState({ name: "", order: 1, description: "" });
  const [updatingChapter, setUpdatingChapter] = useState(false);

  // States for Deletion
  const [confirmDeleteChapter, setConfirmDeleteChapter] = useState<string | null>(null);

  // States for Resource Management
  const [managingResourcesFor, setManagingResourcesFor] = useState<string | null>(null);
  const [resourceForm, setResourceForm] = useState({ title: "", type: "PDF", url: "", isPremium: false });
  const [resourceFile, setResourceFile] = useState<File | null>(null);
  const [uploadingResource, setUploadingResource] = useState(false);

  const loadCurriculum = useCallback(async () => {
    if (!subjectId) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setLoadError("");
    setDatasetChanged(false);

    try {
      const [subjectsRes, chaptersRes, firstPageRes] = await Promise.all([
        fetch("/api/writers-hub/subjects", { signal: controller.signal }),
        fetch(`/api/writers-hub/chapters?subject=${encodeURIComponent(subjectId)}`, {
          signal: controller.signal,
        }),
        fetch(
          `/api/writers-hub/notes?view=curriculum&subject=${encodeURIComponent(subjectId)}&limit=100&page=1`,
          { signal: controller.signal },
        ),
      ]);

      if (!subjectsRes.ok || !chaptersRes.ok || !firstPageRes.ok) {
        throw new Error("Couldn’t load the full curriculum");
      }

      const [subjectsData, chaptersData, firstNotesData] = await Promise.all([
        subjectsRes.json(),
        chaptersRes.json(),
        firstPageRes.json(),
      ]);

      if (controller.signal.aborted) return;

      const allSubjects = subjectsData.subjects || subjectsData || [];
      const foundSubject = allSubjects.find((s: { _id: string }) => s._id === subjectId);
      if (!foundSubject) {
        showToast("Subject not found", "error");
        router.push("/writers-hub/curriculum");
        return;
      }

      // Fetch remaining pages up to totalPages (limit=100 per page), deduplicating by _id
      const expectedTotal = Number(firstNotesData.total || 0);
      const totalPages = Math.max(1, Number(firstNotesData.totalPages || 1));
      const deduped = new Map<string, OutlineNoteInput>();
      for (const n of (firstNotesData.notes || []) as OutlineNoteInput[]) {
        if (n?._id) deduped.set(String(n._id), n);
      }

      for (let p = 2; p <= totalPages; p += 1) {
        const pageRes = await fetch(
          `/api/writers-hub/notes?view=curriculum&subject=${encodeURIComponent(subjectId)}&limit=100&page=${p}`,
          { signal: controller.signal },
        );
        if (!pageRes.ok) {
          throw new Error("Couldn’t load the full curriculum");
        }
        const pageData = await pageRes.json();
        if (controller.signal.aborted) return;
        for (const n of (pageData.notes || []) as OutlineNoteInput[]) {
          if (n?._id) deduped.set(String(n._id), n);
        }
      }

      if (deduped.size !== expectedTotal) {
        setDatasetChanged(true);
      }

      setSubject(foundSubject);
      setChapters(chaptersData.chapters || chaptersData || []);
      setNotes(Array.from(deduped.values()));
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      console.error(err);
      setLoadError("Couldn’t load the full curriculum");
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [subjectId, router, showToast]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadCurriculum();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [loadCurriculum]);

  const openSubjectSettings = () => {
    setSubjectForm({
      name: subject.name || "",
      description: subject.description || "",
      level: subject.level || "All Levels",
      alignments: subject.alignments ? subject.alignments.join(", ") : "",
      coverImage: subject.coverImage || "",
      isRestricted: subject.isRestricted,
      status: subject.status === "draft" ? "draft" : "published",
    });
    setShowSubjectSettings(true);
  };

  const handleUpdateSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subjectForm.name.trim()) return;
    setUpdatingSubject(true);
    try {
      const alignmentsArray = subjectForm.alignments.split(",").map(s => s.trim()).filter(Boolean);
      const res = await fetch(`/api/writers-hub/subjects/${subjectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...subjectForm, alignments: alignmentsArray })
      });
      if (!res.ok) {
        const errorData = await res.json();
        throw new Error(errorData.error || "Failed to update");
      }
      const updated = await res.json();
      setSubject(updated);
      setShowSubjectSettings(false);
      showToast("Course settings updated", "success");
    } catch (err: any) {
      showToast(err.message, "error");
    } finally {
      setUpdatingSubject(false);
    }
  };

  const handleCreateChapter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chapterForm.name.trim()) return;
    setCreatingChapter(true);
    try {
      const res = await fetch("/api/writers-hub/chapters", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...chapterForm, subject: subjectId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      
      setChapters(prev => [...prev, data].sort((a, b) => a.order - b.order));
      setChapterForm({ name: "", order: chapters.length + 2, description: "" });
      setShowChapterForm(false);
      showToast("Module created", "success");
    } catch (err: any) {
      showToast(err.message, "error");
    } finally {
      setCreatingChapter(false);
    }
  };

  const openEditChapter = (chapter: any) => {
    setEditChapterForm({
      name: chapter.name,
      order: chapter.order,
      description: chapter.description || ""
    });
    setEditingChapterId(chapter._id);
  };

  const handleUpdateChapter = async (e: React.FormEvent, id: string) => {
    e.preventDefault();
    if (!editChapterForm.name.trim()) return;
    setUpdatingChapter(true);
    try {
      const res = await fetch(`/api/writers-hub/chapters/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editChapterForm)
      });
      if (!res.ok) throw new Error("Failed to update");
      const updated = await res.json();
      setChapters(prev => prev.map(c => c._id === id ? updated : c).sort((a,b) => a.order - b.order));
      setEditingChapterId(null);
      showToast("Module updated", "success");
    } catch (err: any) {
      showToast(err.message, "error");
    } finally {
      setUpdatingChapter(false);
    }
  };

  const handleDeleteChapter = async (id: string) => {
    try {
      const res = await fetch(`/api/writers-hub/chapters/${id}`, { method: "DELETE" });
      if (res.ok) {
        setChapters(prev => prev.filter(c => c._id !== id));
        showToast("Module deleted", "success");
      } else {
        const errorData = await res.json();
        throw new Error(errorData.error || "Failed to delete");
      }
    } catch (err: any) {
      showToast(err.message, "error");
    } finally {
      setConfirmDeleteChapter(null);
    }
  };

  const handleAddResource = async (e: React.FormEvent, chapterId: string) => {
    e.preventDefault();
    if (!resourceForm.title.trim()) return showToast("Resource title is required", "error");
    if (!resourceForm.url.trim() && !resourceFile) return showToast("File or Link is required", "error");
    
    setUploadingResource(true);
    let finalUrl = resourceForm.url;

    try {
      // 1. Upload File if selected
      if (resourceFile) {
        const formData = new FormData();
        formData.append("file", resourceFile);
        formData.append("folder", "resources");
        
        const uploadRes = await fetch("/api/upload", {
          method: "POST",
          body: formData,
        });
        const uploadData = await uploadRes.json();
        if (!uploadRes.ok) throw new Error(uploadData.error || "File upload failed");
        
        finalUrl = uploadData.url;
      }

      // 2. Add resource to chapter
      const chapter = chapters.find(c => c._id === chapterId);
      if (!chapter) throw new Error("Chapter not found");
      
      const newResource = {
        title: resourceForm.title,
        type: resourceForm.type,
        url: finalUrl,
        isPremium: resourceForm.isPremium
      };
      
      const updatedResources = [...(chapter.resources || []), newResource];
      
      const res = await fetch(`/api/writers-hub/chapters/${chapterId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resources: updatedResources })
      });
      
      if (!res.ok) throw new Error("Failed to add resource");
      const updatedChapter = await res.json();
      
      setChapters(prev => prev.map(c => c._id === chapterId ? updatedChapter : c).sort((a,b) => a.order - b.order));
      showToast("Resource added", "success");
      
      // Reset form
      setResourceForm({ title: "", type: "PDF", url: "", isPremium: false });
      setResourceFile(null);
      
    } catch (err: any) {
      showToast(err.message, "error");
    } finally {
      setUploadingResource(false);
    }
  };

  const handleDeleteResource = async (chapterId: string, resourceIndex: number) => {
    if (!confirm("Are you sure you want to delete this resource?")) return;
    
    try {
      const chapter = chapters.find(c => c._id === chapterId);
      if (!chapter) throw new Error("Chapter not found");
      
      const updatedResources = [...(chapter.resources || [])];
      updatedResources.splice(resourceIndex, 1);
      
      const res = await fetch(`/api/writers-hub/chapters/${chapterId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resources: updatedResources })
      });
      
      if (!res.ok) throw new Error("Failed to delete resource");
      const updatedChapter = await res.json();
      
      setChapters(prev => prev.map(c => c._id === chapterId ? updatedChapter : c).sort((a,b) => a.order - b.order));
      showToast("Resource deleted", "success");
    } catch (err: any) {
      showToast(err.message, "error");
    }
  };

  const outline = useMemo(
    () =>
      buildCourseOutline({
        chapters: chapters as OutlineChapterInput[],
        notes,
        unassignedLabel: "Unassigned",
      }),
    [chapters, notes],
  );
  const duplicateChapterOrders = useMemo(
    () => findDuplicateOrders(outline.groups.filter((g) => !g.isVirtualUnassigned)),
    [outline.groups],
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="max-w-xl mx-auto py-20 text-center space-y-4">
        <AlertTriangle className="w-10 h-10 text-red-400 mx-auto" />
        <h2 className="text-xl font-bold text-white">{loadError}</h2>
        <p className="text-sm text-zinc-400">
          We couldn’t retrieve every module and lesson for this course. Please try again.
        </p>
        <button
          type="button"
          onClick={() => void loadCurriculum()}
          className="inline-flex items-center gap-2 bg-accent text-black px-5 py-2.5 rounded-lg text-sm font-semibold hover:bg-accent/90"
        >
          <RefreshCw className="w-4 h-4" /> Retry
        </button>
      </div>
    );
  }

  if (!subject) return null;

  const qNorm = searchFilter.normalize("NFC").trim().toLowerCase();
  const isFiltering = qNorm.length > 0 || statusFilter !== "all";

  return (
    <div className="max-w-5xl mx-auto pb-20 animate-fade-in space-y-8">
      {/* Back button */}
      <Link 
        href="/writers-hub/curriculum"
        className="inline-flex items-center gap-2 text-zinc-400 hover:text-white transition-colors text-sm font-medium"
      >
        <ArrowLeft className="w-4 h-4" />
        Back to Curriculum
      </Link>

      {/* Subject Header Banner */}
      <div className="relative bg-zinc-900 border border-white/5 rounded-2xl overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-r from-zinc-900 via-zinc-900/80 to-transparent z-10" />
        {subject.coverImage && (
          <img 
            src={subject.coverImage} 
            alt={subject.name} 
            className="absolute inset-0 w-full h-full object-cover opacity-30"
          />
        )}
        <div className="relative z-20 p-8 flex flex-col md:flex-row gap-6 justify-between items-start md:items-end">
          <div className="max-w-2xl">
            <div className="flex flex-wrap items-center gap-2 mb-3">
              {subject.status === "draft" ? (
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-500/20 text-amber-400 border border-amber-500/30 uppercase tracking-wider">
                  🟡 Draft / Hidden
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 uppercase tracking-wider">
                  🟢 Published
                </span>
              )}
              {subject.level && subject.level !== "All Levels" && (
                <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-accent/20 text-accent border border-accent/30 uppercase tracking-wider">
                  {subject.level}
                </span>
              )}
              {subject.alignments?.map((tag: string, i: number) => (
                <span key={i} className="px-2 py-0.5 rounded text-[10px] font-medium bg-zinc-800/80 text-zinc-300 border border-zinc-700/80 uppercase tracking-wider">
                  {tag}
                </span>
              ))}
            </div>
            <h1 className="text-4xl font-bold text-white tracking-tight mb-2">{subject.name}</h1>
            {subject.description && (
              <p className="text-zinc-300 text-sm leading-relaxed">{subject.description}</p>
            )}
          </div>
          <button 
            onClick={openSubjectSettings}
            className="flex items-center gap-2 bg-white/10 hover:bg-white/20 text-white px-4 py-2 rounded-lg text-sm font-medium transition-colors backdrop-blur-md"
          >
            <Settings className="w-4 h-4" />
            Course Settings
          </button>
        </div>
      </div>

      {/* Modules (Chapters) List */}
      <div className="space-y-6">
        {datasetChanged && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
            <span>The course changed while loading pages. Reload to ensure the outline is complete.</span>
            <button
              type="button"
              onClick={() => void loadCurriculum()}
              className="inline-flex items-center gap-1 rounded-md bg-amber-500/20 px-3 py-1 font-semibold hover:bg-amber-500/30 shrink-0"
            >
              <RefreshCw className="w-3 h-3" /> Reload
            </button>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            Course Structure
            <span className="text-xs bg-white/10 text-zinc-400 px-2 py-1 rounded-full font-normal">
              {chapters.length} Modules · {outline.totalNotes} Lessons
            </span>
          </h2>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                placeholder="Search lessons..."
                aria-label="Search lessons in curriculum"
                className="bg-zinc-900 border border-white/10 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-accent/50"
              />
            </div>
            {(["all", "draft", "scheduled", "published"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium capitalize transition-colors border ${
                  statusFilter === st
                    ? "bg-accent text-black border-accent font-semibold"
                    : "bg-zinc-900 text-zinc-400 border-white/10 hover:text-white"
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          {outline.groups.length === 0 ? (
            <div className="bg-zinc-900/40 border border-white/5 border-dashed rounded-xl p-12 text-center text-zinc-500">
              <p>No modules created yet. Add your first module below.</p>
            </div>
          ) : (
            outline.groups.map((chapter) => {
              const allChapterNotes = chapter.notes || [];
              const duplicateLessonOrders = findDuplicateOrders(allChapterNotes);
              const chapterNotes = allChapterNotes.filter((n) => {
                if (statusFilter !== "all" && String(n.status || "draft") !== statusFilter) {
                  return false;
                }
                if (qNorm && !n.title.normalize("NFC").toLowerCase().includes(qNorm)) {
                  return false;
                }
                return true;
              });
              if (isFiltering && chapterNotes.length === 0 && !chapter.name.normalize("NFC").toLowerCase().includes(qNorm)) {
                return null;
              }
              const isChapterTie =
                !chapter.isVirtualUnassigned &&
                chapter.order !== null &&
                duplicateChapterOrders.has(chapter.order);

              return (
                <div
                  key={chapter._id}
                  className={`bg-zinc-900 border rounded-xl overflow-hidden shadow-lg ${
                    chapter.isVirtualUnassigned ? "border-amber-500/30" : "border-white/5"
                  }`}
                >
                  {/* Module Header / Settings Form */}
                  {!chapter.isVirtualUnassigned && editingChapterId === chapter._id ? (
                    <form onSubmit={(e) => handleUpdateChapter(e, chapter._id)} className="bg-zinc-950 p-4 border-b border-white/5">
                      <div className="flex gap-4 items-start">
                        <div>
                          <label className="text-[10px] text-zinc-500 block mb-1">Order</label>
                          <input
                            type="number"
                            value={editChapterForm.order}
                            onChange={e => setEditChapterForm(p => ({ ...p, order: parseInt(e.target.value) || 1 }))}
                            className="w-16 bg-black/40 border border-zinc-800 rounded px-2 py-1.5 text-xs text-white focus:border-accent/50 outline-none"
                          />
                        </div>
                        <div className="flex-1">
                          <label className="text-[10px] text-zinc-500 block mb-1">Module Name</label>
                          <input
                            type="text"
                            value={editChapterForm.name}
                            onChange={e => setEditChapterForm(p => ({ ...p, name: e.target.value }))}
                            className="w-full bg-black/40 border border-zinc-800 rounded px-3 py-1.5 text-xs text-white focus:border-accent/50 outline-none"
                            autoFocus
                          />
                        </div>
                      </div>
                      <div className="mt-3 flex items-center justify-between">
                        <div className="flex-1 pr-4">
                           <label className="text-[10px] text-zinc-500 block mb-1">Description</label>
                           <input
                              type="text"
                              value={editChapterForm.description}
                              onChange={e => setEditChapterForm(p => ({ ...p, description: e.target.value }))}
                              className="w-full bg-black/40 border border-zinc-800 rounded px-3 py-1.5 text-xs text-white focus:border-accent/50 outline-none"
                            />
                        </div>
                        <div className="flex items-center gap-2 mt-4 shrink-0">
                          <button
                            type="submit"
                            disabled={updatingChapter}
                            className="bg-accent text-black px-3 py-1.5 rounded text-xs font-semibold hover:bg-accent/90"
                          >
                            {updatingChapter ? "Saving..." : "Save"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingChapterId(null)}
                            className="px-3 py-1.5 text-xs text-zinc-400 hover:text-white"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    </form>
                  ) : (
                    <div className="bg-zinc-950 p-4 border-b border-white/5 flex items-center justify-between group">
                      <div className="flex items-center gap-4">
                        <div className={`w-8 h-8 rounded-lg flex items-center justify-center font-bold text-sm border ${
                          chapter.isVirtualUnassigned
                            ? "bg-amber-500/10 text-amber-400 border-amber-500/30"
                            : "bg-zinc-800 text-zinc-400 border-white/5"
                        }`}>
                          {chapter.isVirtualUnassigned ? "!" : (chapter.order ?? 0)}
                        </div>
                        <div>
                          <h3 className="text-white font-semibold text-base flex flex-wrap items-center gap-2">
                            {chapter.name}
                            <span className="text-[11px] font-mono text-zinc-500 font-normal">
                              ({allChapterNotes.length})
                            </span>
                            {isChapterTie && (
                              <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                Duplicate order
                              </span>
                            )}
                          </h3>
                          {chapter.description && (
                            <p className="text-xs text-zinc-500 mt-0.5">{chapter.description}</p>
                          )}
                          {chapter.isVirtualUnassigned && (
                            <p className="text-xs text-amber-400/80 mt-0.5">
                              These lessons have no valid chapter in this course. Edit each lesson to assign one.
                            </p>
                          )}
                        </div>
                      </div>
                      {!chapter.isVirtualUnassigned && (
                        <div className="flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-all">
                          <button
                            onClick={() => openEditChapter(chapter)}
                            className="p-2 text-zinc-400 hover:text-accent rounded-lg hover:bg-accent/10"
                            title="Module Settings"
                          >
                            <Settings className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => setConfirmDeleteChapter(chapter._id)}
                            className="p-2 text-zinc-400 hover:text-red-400 rounded-lg hover:bg-red-400/10"
                            title="Delete Module"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Lessons List */}
                  <div className="p-2 space-y-1">
                    {chapterNotes.length === 0 ? (
                      <div className="p-4 text-xs text-zinc-500 italic text-center">
                        {isFiltering ? "No lessons match the current filter." : "No lessons in this module."}
                      </div>
                    ) : (
                      chapterNotes.map((note) => {
                        const isOrderTie =
                          typeof note.order === "number" && duplicateLessonOrders.has(note.order);
                        const authorName =
                          typeof note.author === "object" && note.author
                            ? note.author.name || "Unknown Author"
                            : "Unknown Author";
                        return (
                          <div key={note._id} className="flex items-center justify-between p-3 rounded-lg hover:bg-white/[0.02] transition-colors group/note border border-transparent hover:border-white/5">
                            <div className="flex items-center gap-3 min-w-0">
                              <FileText className="w-4 h-4 text-zinc-500 group-hover/note:text-accent transition-colors shrink-0" />
                              <div className="min-w-0">
                                <div className="text-sm text-zinc-200 group-hover/note:text-white font-medium break-words">
                                  {note.title}
                                </div>
                                <div className="text-[10px] text-zinc-500 flex flex-wrap items-center gap-2 mt-0.5">
                                  <span className="font-mono text-zinc-400">#{note.order ?? 0}</span>
                                  {isOrderTie && (
                                    <span className="px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                      Order tie
                                    </span>
                                  )}
                                  <span>•</span>
                                  <span className={`capitalize ${note.status === 'published' ? 'text-emerald-400' : 'text-amber-400'}`}>
                                    {note.status}
                                  </span>
                                  <span>•</span>
                                  <span>{authorName}</span>
                                </div>
                              </div>
                            </div>
                            <Link
                              href={`/writers-hub/editor?id=${note._id}&type=note`}
                              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-zinc-400 hover:text-white opacity-100 sm:opacity-0 sm:group-hover/note:opacity-100 transition-all rounded-lg hover:bg-white/10 shrink-0"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              Edit Lesson
                            </Link>
                          </div>
                        );
                      })
                    )}

                    {/* Inline Resources List */}
                    {!chapter.isVirtualUnassigned && chapter.resources && chapter.resources.length > 0 && (
                      <div className="mt-2 pt-2 border-t border-white/5 space-y-1">
                        <div className="px-3 py-1.5 text-[10px] font-bold text-zinc-500 uppercase tracking-widest flex items-center gap-2">
                          <BookOpen className="w-3 h-3" /> Study Materials
                        </div>
                        {chapter.resources.map((res: any, rIdx: number) => (
                          <div key={rIdx} className="flex items-center justify-between p-3 rounded-lg hover:bg-white/[0.02] transition-colors group/res border border-transparent hover:border-white/5">
                            <div className="flex items-center gap-3">
                              <div className="text-zinc-500 group-hover/res:text-accent transition-colors">
                                {res.type === 'PDF' || res.type === 'Document' ? <FileText className="w-4 h-4" /> : <LinkIcon className="w-4 h-4" />}
                              </div>
                              <div>
                                <div className="text-sm text-zinc-200 group-hover/res:text-white font-medium flex items-center gap-2">
                                  {res.title}
                                  {res.isPremium && <span className="text-[9px] bg-amber-500/20 text-amber-400 px-1.5 py-0.5 rounded border border-amber-500/30 uppercase font-bold tracking-wider">Premium</span>}
                                </div>
                                <div className="text-[10px] text-zinc-500 mt-0.5">
                                  {res.type}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 opacity-0 group-hover/res:opacity-100 transition-all">
                              <a
                                href={res.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-white/10"
                                title="View/Download"
                              >
                                <Download className="w-3.5 h-3.5" />
                              </a>
                              <button
                                onClick={() => handleDeleteResource(chapter._id, rIdx)}
                                className="p-2 text-zinc-400 hover:text-red-400 rounded-lg hover:bg-red-400/10"
                                title="Delete Resource"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Action Buttons */}
                    {!chapter.isVirtualUnassigned && (
                      <div className="p-2 border-t border-white/5 mt-2 pt-3 flex items-center gap-3">
                        <Link
                          href={`/writers-hub/editor?type=note&subject=${subject._id}&chapter=${chapter._id}`}
                          className="flex items-center gap-2 text-xs font-medium text-zinc-400 hover:text-accent px-3 py-2 rounded-lg hover:bg-accent/10 transition-colors w-max"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add Lesson
                        </Link>
                        <button
                          onClick={() => setManagingResourcesFor(chapter._id)}
                          className="flex items-center gap-2 text-xs font-medium text-zinc-400 hover:text-accent px-3 py-2 rounded-lg hover:bg-accent/10 transition-colors w-max"
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                          Add Resource
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}

          {/* Add Module Form */}
          {showChapterForm ? (
            <form onSubmit={handleCreateChapter} className="bg-zinc-900 border border-accent/20 rounded-xl p-5 mt-6 shadow-[0_0_20px_rgba(0,255,157,0.05)]">
              <h3 className="text-sm font-semibold text-accent mb-4">Create New Module</h3>
              <div className="flex gap-4 items-start">
                <div>
                  <label className="text-xs text-zinc-500 block mb-1.5">Order</label>
                  <input
                    type="number"
                    value={chapterForm.order}
                    onChange={e => setChapterForm(p => ({ ...p, order: parseInt(e.target.value) || 1 }))}
                    className="w-20 bg-black/40 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-white focus:border-accent/50 outline-none"
                  />
                </div>
                <div className="flex-1">
                  <label className="text-xs text-zinc-500 block mb-1.5">Module Name *</label>
                  <input
                    type="text"
                    value={chapterForm.name}
                    onChange={e => setChapterForm(p => ({ ...p, name: e.target.value }))}
                    placeholder="e.g. Introduction to Variables"
                    className="w-full bg-black/40 border border-zinc-800 rounded-lg px-4 py-2 text-sm text-white focus:border-accent/50 outline-none"
                    autoFocus
                  />
                </div>
              </div>
              <div className="mt-4">
                <label className="text-xs text-zinc-500 block mb-1.5">Description (Optional)</label>
                <input
                  type="text"
                  value={chapterForm.description}
                  onChange={e => setChapterForm(p => ({ ...p, description: e.target.value }))}
                  placeholder="Briefly describe what this module covers"
                  className="w-full bg-black/40 border border-zinc-800 rounded-lg px-4 py-2 text-sm text-white focus:border-accent/50 outline-none"
                />
              </div>
              <div className="flex items-center gap-3 mt-5">
                <button
                  type="submit"
                  disabled={creatingChapter}
                  className="bg-accent text-black px-5 py-2 rounded-lg text-sm font-semibold hover:bg-accent/90 transition-colors"
                >
                  {creatingChapter ? "Saving..." : "Save Module"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowChapterForm(false)}
                  className="px-4 py-2 text-sm text-zinc-400 hover:text-white"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button
              onClick={() => {
                setChapterForm({ name: "", order: chapters.length + 1, description: "" });
                setShowChapterForm(true);
              }}
              className="w-full flex items-center justify-center gap-2 bg-zinc-900/50 border border-white/5 border-dashed rounded-xl p-4 text-zinc-400 hover:text-white hover:border-white/20 transition-colors mt-6"
            >
              <Plus className="w-4 h-4" />
              <span className="font-medium text-sm">Add New Module</span>
            </button>
          )}
        </div>
      </div>

      {/* Subject Settings Modal Overlay */}
      {showSubjectSettings && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="bg-[#0A0A0A] border border-white/10 rounded-2xl w-full max-w-xl overflow-hidden shadow-2xl">
            <div className="p-6 border-b border-white/10 flex items-center justify-between">
              <h2 className="text-xl font-bold text-white">Course Settings</h2>
              <button 
                onClick={() => setShowSubjectSettings(false)}
                className="text-zinc-500 hover:text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <form onSubmit={handleUpdateSubject} className="p-6 space-y-4">
              <div>
                <label className="text-xs text-zinc-500 block mb-1.5">Course Name *</label>
                <input
                  type="text"
                  value={subjectForm.name}
                  onChange={(e) => setSubjectForm((p) => ({ ...p, name: e.target.value }))}
                  className="w-full bg-zinc-900 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white focus:outline-none focus:border-accent/50"
                  required
                />
              </div>
              <div>
                <label className="text-xs text-zinc-500 block mb-1.5">Description</label>
                <textarea
                  value={subjectForm.description}
                  onChange={(e) => setSubjectForm((p) => ({ ...p, description: e.target.value }))}
                  rows={3}
                  className="w-full bg-zinc-900 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white focus:outline-none focus:border-accent/50 resize-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-xs text-zinc-500 block mb-1.5">Level</label>
                  <select
                    value={subjectForm.level}
                    onChange={(e) => setSubjectForm((p) => ({ ...p, level: e.target.value }))}
                    className="w-full bg-zinc-900 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white focus:outline-none focus:border-accent/50"
                  >
                    <option value="All Levels">All Levels</option>
                    <option value="Beginner">Beginner</option>
                    <option value="Intermediate">Intermediate</option>
                    <option value="Advanced">Advanced</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-zinc-500 block mb-1.5">Course Visibility</label>
                  <select
                    value={subjectForm.status || "published"}
                    onChange={(e) => setSubjectForm((p) => ({ ...p, status: e.target.value as "published" | "draft" }))}
                    className="w-full bg-zinc-900 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white focus:outline-none focus:border-accent/50 font-medium"
                  >
                    <option value="published">🟢 Published (Live on Site)</option>
                    <option value="draft">🟡 Draft / Hidden (Private to Admins)</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="text-xs text-zinc-500 block mb-1.5">Course Access</label>
                  <select
                    value={subjectForm.isRestricted === undefined ? "default" : subjectForm.isRestricted ? "restricted" : "open"}
                    onChange={(e) => {
                      const val = e.target.value;
                      let isRestricted = undefined;
                      if (val === "restricted") isRestricted = true;
                      if (val === "open") isRestricted = false;
                      setSubjectForm(p => ({ ...p, isRestricted }));
                    }}
                    className="w-full bg-zinc-900 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white focus:outline-none focus:border-accent/50"
                  >
                    <option value="default">Use Default Rules (Based on Level)</option>
                    <option value="open">Open to All (No Lock)</option>
                    <option value="restricted">Restricted (Require Profile)</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-zinc-500 block mb-1.5">Tags / Alignments</label>
                  <input
                    type="text"
                    value={subjectForm.alignments}
                    onChange={(e) => setSubjectForm((p) => ({ ...p, alignments: e.target.value }))}
                    placeholder="Comma separated"
                    className="w-full bg-zinc-900 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white focus:outline-none focus:border-accent/50"
                  />
                </div>
              </div>
              <div>
                <label className="text-xs text-zinc-500 block mb-1.5">Cover Image URL</label>
                <input
                  type="text"
                  value={subjectForm.coverImage}
                  onChange={(e) => setSubjectForm((p) => ({ ...p, coverImage: e.target.value }))}
                  className="w-full bg-zinc-900 border border-white/10 rounded-lg px-4 py-2.5 text-sm text-white focus:outline-none focus:border-accent/50"
                />
              </div>
              
              <div className="flex justify-end gap-3 pt-4 border-t border-white/10 mt-6">
                <button
                  type="button"
                  onClick={() => setShowSubjectSettings(false)}
                  className="px-4 py-2 rounded-lg text-sm text-zinc-400 hover:text-white hover:bg-white/5 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updatingSubject}
                  className="bg-accent text-black px-6 py-2 rounded-lg text-sm font-semibold hover:bg-accent/90 transition-colors disabled:opacity-50"
                >
                  {updatingSubject ? "Saving..." : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        isOpen={!!confirmDeleteChapter}
        onClose={() => setConfirmDeleteChapter(null)}
        onConfirm={() => confirmDeleteChapter && handleDeleteChapter(confirmDeleteChapter)}
        title="Delete Module?"
        description="Are you sure you want to delete this module? This action cannot be undone."
        variant="danger"
        confirmText="Delete Module"
      />

      {/* Resource Management Modal */}
      {managingResourcesFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="bg-[#0A0A0A] border border-white/10 rounded-2xl w-full max-w-2xl overflow-hidden shadow-2xl flex flex-col max-h-[85vh]">
            <div className="p-6 border-b border-white/10 flex items-center justify-between shrink-0">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <BookOpen className="w-5 h-5 text-accent" />
                Manage Resources
              </h2>
              <button 
                onClick={() => setManagingResourcesFor(null)}
                className="text-zinc-500 hover:text-white transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* Add New Resource Form */}
              <form onSubmit={(e) => handleAddResource(e, managingResourcesFor)} className="bg-zinc-900/50 border border-white/5 p-5 rounded-xl space-y-4">
                <h3 className="text-sm font-semibold text-accent flex items-center gap-2">
                  <Plus className="w-4 h-4" />
                  Add New Resource
                </h3>
                
                <div className="grid grid-cols-3 gap-4">
                  <div className="col-span-2">
                    <label className="text-xs text-zinc-500 block mb-1.5">Resource Title *</label>
                    <input
                      type="text"
                      value={resourceForm.title}
                      onChange={(e) => setResourceForm(p => ({ ...p, title: e.target.value }))}
                      className="w-full bg-black/40 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-white focus:border-accent/50 outline-none"
                      placeholder="e.g. Arrays Cheat Sheet"
                      required
                    />
                  </div>
                  <div>
                    <label className="text-xs text-zinc-500 block mb-1.5">Type</label>
                    <select
                      value={resourceForm.type}
                      onChange={(e) => setResourceForm(p => ({ ...p, type: e.target.value }))}
                      className="w-full bg-black/40 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-white focus:border-accent/50 outline-none"
                    >
                      <option value="PDF">PDF</option>
                      <option value="Image">Image</option>
                      <option value="Document">Document</option>
                      <option value="Link">External Link</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-xs text-zinc-500 block mb-1.5">Upload File OR Paste URL *</label>
                  <div className="flex gap-3 items-center">
                    <input
                      type="file"
                      onChange={(e) => setResourceFile(e.target.files?.[0] || null)}
                      className="flex-1 block w-full text-xs text-zinc-400
                        file:mr-4 file:py-2 file:px-4
                        file:rounded-lg file:border-0
                        file:text-xs file:font-semibold
                        file:bg-accent/10 file:text-accent
                        hover:file:bg-accent/20 cursor-pointer"
                    />
                    <span className="text-xs text-zinc-600 font-medium">OR</span>
                    <input
                      type="text"
                      value={resourceForm.url}
                      onChange={(e) => setResourceForm(p => ({ ...p, url: e.target.value }))}
                      className="flex-1 bg-black/40 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-white focus:border-accent/50 outline-none"
                      placeholder="https://..."
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2 pt-2">
                  <input
                    type="checkbox"
                    id="isPremium"
                    checked={resourceForm.isPremium}
                    onChange={(e) => setResourceForm(p => ({ ...p, isPremium: e.target.checked }))}
                    className="rounded border-zinc-700 bg-black/40 text-accent focus:ring-accent/50 focus:ring-offset-0"
                  />
                  <label htmlFor="isPremium" className="text-xs text-zinc-400 cursor-pointer">
                    Mark as Premium (lock for non-paid users)
                  </label>
                </div>

                <div className="pt-2 border-t border-white/5 flex justify-end">
                  <button
                    type="submit"
                    disabled={uploadingResource}
                    className="bg-accent text-black px-4 py-2 rounded-lg text-sm font-semibold hover:bg-accent/90 transition-colors flex items-center gap-2 disabled:opacity-50"
                  >
                    {uploadingResource ? "Uploading..." : "Add Resource"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
