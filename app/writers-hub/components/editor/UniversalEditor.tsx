"use client";

import { Editor as RichTextEditor } from "@/app/components/editor/Editor";
import { useState, useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useToast } from "@/app/context/ToastContext";
import { EditorGuide } from "./EditorGuide";
import { Editor as TiptapEditor } from "@tiptap/react";
import { useSession } from "next-auth/react";
import { AnimatePresence, motion } from "framer-motion";
import { Search, X, Image as ImageIcon, Calendar } from "lucide-react";
import { Button } from "@/app/components/ui/Button";
import { useDebouncedCallback } from "use-debounce";

// Sub-components
import { RevisionsModal } from "./RevisionsModal"; // Add Import
import { EditorHeader } from "./EditorHeader"; // This import was missing and is needed for EditorHeader component

import { EditorMain } from "./EditorMain";
import { EditorSEO } from "./EditorSEO";
import { EditorSidebar } from "./EditorSidebar";
import { ZenModeOverlay, RestoreDraftPrompt } from "./EditorOverlays";
import { NotePreviewModal, type NotePreviewSnapshot } from "./NotePreviewModal";
import { evaluateLessonPublishChecklist, type LessonJsonNode } from "@/lib/lesson-preview";

interface MediaItem {
  _id: string;
  url: string;
  filename: string;
}

interface UniversalEditorProps {
  initialData?: any;
  isEdit?: boolean;
  contentType?: 'post' | 'note';
}

export default function UniversalEditor({
  initialData,
  isEdit = false,
  contentType = 'post',
}: UniversalEditorProps) {
  const router = useRouter();
  const { data: session } = useSession();
  const { showToast } = useToast();
  const searchParams = useSearchParams();
  const editorRef = useRef<any>(null);

  const userRoles = (session?.user as any)?.roles || [];
  const isSuperAdmin = Array.isArray(userRoles) 
    ? userRoles.some(r => ['SUPER_ADMIN', 'super_admin', 'ADMIN', 'admin'].includes(r)) 
    : ['SUPER_ADMIN', 'super_admin', 'ADMIN', 'admin'].includes(userRoles);
  const [tempDraftId, setTempDraftId] = useState<string>("");

  const [users, setUsers] = useState<any[]>([]);
  useEffect(() => {
    if (isSuperAdmin && users.length === 0) {
      fetch("/api/users?roles=ADMIN,SUPER_ADMIN,WRITER&limit=all&sortBy=name&order=asc")
        .then((res) => res.json())
        .then((data) => {
          if (data.users && Array.isArray(data.users)) {
            const validUsers = data.users.filter((u: any) => {
              const uRoles = Array.isArray(u.roles) ? u.roles : (u.roles ? [u.roles] : (u.role ? [u.role] : []));
              return uRoles.some((r: string) => ['ADMIN', 'SUPER_ADMIN', 'WRITER', 'admin', 'super_admin', 'writer'].includes(r));
            });
            validUsers.sort((a: any, b: any) => (a.name || "").localeCompare(b.name || ""));
            setUsers(validUsers);
          }
        })
        .catch((err) => console.error("Failed to load users", err));
    }
  }, [isSuperAdmin]);

  useEffect(() => {
    if (!isEdit && !initialData) {
      const currentTempId = searchParams.get("tempId");
      if (currentTempId) {
        setTempDraftId(currentTempId);
      } else {
        const generateId = () => 
          typeof crypto !== 'undefined' && crypto.randomUUID 
            ? crypto.randomUUID() 
            : Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
            
        const newId = generateId();
        const currentSearchParams = new URLSearchParams(window.location.search);
        currentSearchParams.set("tempId", newId);
        const newUrl = window.location.pathname + "?" + currentSearchParams.toString();
        window.history.replaceState({}, "", newUrl);
        setTempDraftId(newId);
      }
    }
  }, [isEdit, initialData, searchParams]);

  const [isZenMode, setIsZenMode] = useState(false);
  const [showSeoPreview, setShowSeoPreview] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [isDirty, setIsDirty] = useState(false);

  const [showRestorePrompt, setShowRestorePrompt] = useState(false);
  const [restoreDraftData, setRestoreDraftData] = useState<any>(null);
  const [isScheduleModalOpen, setIsScheduleModalOpen] = useState(false);

  const [isMediaModalOpen, setIsMediaModalOpen] = useState(false);
  const [manualImageUrl, setManualImageUrl] = useState("");
  const [mediaLibrary, setMediaLibrary] = useState<MediaItem[]>([]);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [mediaSearchTerm, setMediaSearchTerm] = useState("");
  const [targetImageField, setTargetImageField] = useState<
    "image" | "ogImage" | "content"
  >("image");

  const [showGuide, setShowGuide] = useState(false);
  const [showRevisions, setShowRevisions] = useState(false);
  const [notePreviewSnapshot, setNotePreviewSnapshot] = useState<NotePreviewSnapshot | null>(null);
  const [showChecklist, setShowChecklist] = useState(false);
  const chapterAbortRef = useRef<AbortController | null>(null);
  const handleRevisionRestore = (revision: any) => {
    setFormData((prev) => ({
      ...prev,
      title: revision.title,
      content: revision.content || "",
      contentJson: revision.contentJson || null,
      excerpt: revision.excerpt || "",
      tags: Array.isArray(revision.tags) ? revision.tags.join(", ") : "",
    }));
    setIsDirty(true);
    showToast(
      `Restored version from ${new Date(revision.createdAt).toLocaleString()}`,
      "success",
    );
  };

  const [editorInstance, setEditorInstance] = useState<TiptapEditor | null>(
    null,
  );

  const [categories, setCategories] = useState<any[]>([]);
  const [loadingCategories, setLoadingCategories] = useState(false);
  const [subjects, setSubjects] = useState<any[]>([]);
  const [loadingSubjects, setLoadingSubjects] = useState(false);
  const [chapters, setChapters] = useState<any[]>([]);
  const [loadingChapters, setLoadingChapters] = useState(false);

  const [formData, setFormData] = useState(() => ({
    title: "",
    slug: "",
    excerpt: "",
    content: "",
    category: "",
    // Pre-fill subject/chapter from URL query params for new notes
    subject: typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('subject') || "" : "",
    chapter: typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('chapter') || "" : "",
    order: 0,
    language: "English",
    author: (!isEdit && !initialData && (session?.user as any)?.id) ? (session?.user as any)?.id : "",
    tags: "",
    image: "",
    status: "draft",
    featured: false,
    isFreePreview: false,
    seoTitle: "",
    seoDescription: "",
    canonicalUrl: "",
    ogImage: "",
    noindex: false,
    scheduledPublishDate: "",
    contentJson: null as any,
    resources: [] as any[],
  }));

  const hasInitializedRef = useRef(false);

  useEffect(() => {
    let storageKey = "";
    if (initialData?._id) {
      storageKey = `${contentType}_draft_${initialData._id}`;
    } else if (tempDraftId) {
      storageKey = `${contentType}_draft_${tempDraftId}`;
    }

    if (initialData && !hasInitializedRef.current) {
      hasInitializedRef.current = true;
      setFormData({
        title: initialData.title || "",
        slug: initialData.slug || "",
        excerpt: initialData.excerpt || "",
        content: initialData.content || "",
        category: initialData.category?._id || initialData.category || "",
        subject: initialData.subject?._id || initialData.subject || "",
        chapter: initialData.chapter?._id || initialData.chapter || "",
        order: initialData.order || 0,
        language: initialData.language || "English",
        author: initialData.author?._id || initialData.author || "",
        tags: Array.isArray(initialData.tags)
          ? initialData.tags.join(", ")
          : initialData.tags || "",
        image: initialData.image || "",
        status: initialData.status || "draft",
        featured: initialData.featured || false,
        isFreePreview: initialData.isFreePreview || false,
        seoTitle: initialData.seoTitle || "",
        seoDescription: initialData.seoDescription || "",
        canonicalUrl: initialData.canonicalUrl || "",
        ogImage: initialData.ogImage || "",
        noindex: initialData.noindex || false,
        scheduledPublishDate: initialData.scheduledPublishDate
          ? (() => {
              // Convert DB UTC Date -> Local Time String (YYYY-MM-DDTHH:mm) for input
              const d = new Date(initialData.scheduledPublishDate);
              const pad = (n: number) => n.toString().padStart(2, "0");
              return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
            })()
          : "",
        contentJson: initialData.contentJson || null,
        resources: initialData.resources || [],
      });
      setIsDirty(false);
    }

    // Check if an AI Draft was dispatched from AI Studio Hub
    if (!initialData && typeof window !== "undefined") {
      const aiDraftRaw = sessionStorage.getItem("cswithbs_ai_draft");
      if (aiDraftRaw) {
        try {
          const aiDraft = JSON.parse(aiDraftRaw);
          sessionStorage.removeItem("cswithbs_ai_draft");
          setFormData((prev) => ({
            ...prev,
            title: aiDraft.title || prev.title,
            slug: aiDraft.slug || prev.slug,
            excerpt: aiDraft.excerpt || prev.excerpt,
            content: aiDraft.content || prev.content,
            tags: Array.isArray(aiDraft.tags) ? aiDraft.tags.join(", ") : (aiDraft.tags || prev.tags),
            subject: aiDraft.subjectId || prev.subject,
            chapter: aiDraft.chapterId || prev.chapter,
            order: typeof aiDraft.order === "number" ? aiDraft.order : prev.order,
            seoTitle: aiDraft.title || prev.seoTitle,
            seoDescription: aiDraft.excerpt || prev.seoDescription,
          }));
          setIsDirty(true);
          showToast("✨ AI Studio draft loaded into editor!", "success");
        } catch (e) {
          console.warn("Could not load AI draft from session storage", e);
        }
      }
    }

    if (storageKey) {
      const localDraftIdx = localStorage.getItem(storageKey);
      if (localDraftIdx) {
        try {
          const parsed = JSON.parse(localDraftIdx);
          const draftData = parsed.timestamp ? parsed.data : parsed;
          const draftTime = parsed.timestamp || 0;

          if (!isEdit) {
            if (draftData.title || draftData.content || draftData.contentJson) {
              setFormData(draftData);
              setIsDirty(true);
              showToast("Restored your previous session", "info");
            }
          } else if (initialData && draftData) {
            const dbTime = new Date(initialData.updatedAt).getTime();
            const hasContentDiff =
              draftData.content !== initialData.content ||
              draftData.title !== initialData.title;

            if (hasContentDiff) {
              if (draftTime > dbTime || !draftTime) {
                setRestoreDraftData(draftData);
                setShowRestorePrompt(true);
              }
            }
          }
        } catch (e) {
          console.error("Failed to parse local draft", e);
        }
      }
    }
  }, [initialData, isEdit, tempDraftId]);

  const [tagInput, setTagInput] = useState("");

  const handleTagKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      const newTag = tagInput.trim().replace(/^,|,$/g, "");
      if (newTag) {
        const currentTags = formData.tags
          ? formData.tags.split(",").map((t) => t.trim())
          : [];
        if (!currentTags.includes(newTag)) {
          const updatedTags = [...currentTags, newTag].join(", ");
          setFormData((prev) => ({ ...prev, tags: updatedTags }));
          setIsDirty(true);
        }
      }
      setTagInput("");
    } else if (e.key === "Backspace" && !tagInput && formData.tags) {
      const currentTags = formData.tags.split(",").map((t) => t.trim());
      currentTags.pop();
      setFormData((prev) => ({ ...prev, tags: currentTags.join(", ") }));
      setIsDirty(true);
    }
  };

  const removeTag = (tagToRemove: string) => {
    if (!formData.tags) return;
    const currentTags =
      typeof formData.tags === "string"
        ? formData.tags.split(",").map((t) => t.trim())
        : Array.isArray(formData.tags)
          ? formData.tags
          : [];
    const updatedTags = currentTags.filter((t) => t !== tagToRemove).join(", ");
    setFormData((prev) => ({ ...prev, tags: updatedTags }));
    setIsDirty(true);
  };

  const generateSlug = () => {
    const slug = formData.title
      .toLowerCase()
      .trim()
      .replace(/[^\w\s-]/g, "")
      .replace(/[\s_-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    setFormData((prev) => ({ ...prev, slug }));
    setIsDirty(true);
  };

  useEffect(() => {
    if (!isDirty) return;
    let storageKey = "";
    if (initialData?._id) {
      storageKey = `${contentType}_draft_${initialData._id}`;
    } else if (tempDraftId) {
      storageKey = `${contentType}_draft_${tempDraftId}`;
    } else {
      return;
    }
    const timer = setTimeout(() => {
      const payload = { timestamp: Date.now(), data: formData };
      localStorage.setItem(storageKey, JSON.stringify(payload));
    }, 1000);
    return () => clearTimeout(timer);
  }, [formData, isDirty, initialData, tempDraftId]);

  const confirmRestore = () => {
    if (restoreDraftData) {
      setFormData(restoreDraftData);
      setIsDirty(true);
      setShowRestorePrompt(false);
      showToast("Draft restored successfully", "success");
    }
  };

  const discardRestore = () => {
    setShowRestorePrompt(false);
    let storageKey = "";
    if (initialData?._id) storageKey = `${contentType}_draft_${initialData._id}`;
    if (storageKey) localStorage.removeItem(storageKey);
    showToast("Local draft discarded", "info");
  };

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  useEffect(() => {
    if (contentType !== 'post') return;
    setLoadingCategories(true);
    fetch(`/api/categories?language=${formData.language}`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data)) {
          setCategories(data);
        }
      })
      .catch((err) => console.error(err))
      .finally(() => setLoadingCategories(false));
  }, [formData.language, isEdit, contentType]);

  useEffect(() => {
    if (contentType !== 'note') return;
    setLoadingSubjects(true);
    fetch(`/api/writers-hub/subjects`)
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data)) {
          setSubjects(data);
        } else if (data.subjects && Array.isArray(data.subjects)) {
          setSubjects(data.subjects);
        }
      })
      .catch((err) => console.error(err))
      .finally(() => setLoadingSubjects(false));
  }, [contentType]);

  useEffect(() => {
    if (contentType !== 'note' || !formData.subject) {
      chapterAbortRef.current?.abort();
      setChapters([]);
      return;
    }
    chapterAbortRef.current?.abort();
    const controller = new AbortController();
    chapterAbortRef.current = controller;
    setLoadingChapters(true);
    fetch(`/api/writers-hub/chapters?subject=${encodeURIComponent(formData.subject)}`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (controller.signal.aborted) return;
        if (Array.isArray(data)) {
          setChapters(data);
        } else if (data?.chapters && Array.isArray(data.chapters)) {
          setChapters(data.chapters);
        } else {
          setChapters([]);
        }
      })
      .catch((err) => {
        if ((err as { name?: string })?.name !== 'AbortError') {
          console.error(err);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingChapters(false);
      });
    return () => controller.abort();
  }, [contentType, formData.subject]);

  useEffect(() => {
    if (isMediaModalOpen && mediaLibrary.length === 0) {
      setLoadingMedia(true);
      fetch("/api/admin/media")
        .then((res) => res.json())
        .then((data) => {
          if (Array.isArray(data)) setMediaLibrary(data);
        })
        .catch((err) => console.error(err))
        .finally(() => setLoadingMedia(false));
    }
  }, [isMediaModalOpen]);

  const handleChange = (
    e: React.ChangeEvent<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >,
  ) => {
    const { name, value, type } = e.target;
    if (
      type === "checkbox" &&
      (e.target as HTMLInputElement).checked !== undefined
    ) {
      const checked = (e.target as HTMLInputElement).checked;
      setFormData((prev) => ({ ...prev, [name]: checked }) as any);
    } else if (contentType === "note" && name === "subject") {
      // Changing course clears stale chapter selection & aborts previous chapter fetch
      // (does NOT affect initial edit hydration, which populates formData directly via useEffect)
      chapterAbortRef.current?.abort();
      setChapters([]);
      setFormData((prev) => ({ ...prev, subject: value, chapter: "" } as typeof prev));
      setIsDirty(true);
    } else {
      setFormData((prev) => ({ ...prev, [name]: value }) as any);
      setIsDirty(true);
    }
  };

  /* 
    DEBOUNCE OPTIMIZATION:
    We debounce the content update to prevent re-rendering the entire admin UI
    on every single keystroke. This makes the editor significantly more responsive
    on large documents.
  */
  const debouncedSetContent = useDebouncedCallback(
    (value: string, json?: any) => {
      setFormData((prev) => ({ ...prev, content: value, contentJson: json }));
      setIsDirty(true);
    },
    500,
  );

  const handleContentChange = (value: string, json?: any) => {
    // Immediate update for local ref if needed (optional),
    // but we primarily want to delay the state update.
    debouncedSetContent(value, json);
  };

  const uploadFile = async (file: File): Promise<string> => {
    setUploading(true);
    const data = new FormData();
    data.append("file", file);
    data.append("folder", "posts");
    try {
      const res = await fetch("/api/upload", { method: "POST", body: data });
      const json = await res.json();
      if (json.url) return json.url;
      throw new Error("No URL returned");
    } catch (err) {
      console.error("Upload failed", err);
      showToast("Image upload failed", "error");
      return "";
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (targetStatus?: string, dataOverride?: any) => {
    debouncedSetContent.cancel();
    const baseData = dataOverride || formData;
    const latestContent =
      !dataOverride && editorInstance ? editorInstance.getHTML() : baseData.content;
    const latestContentJson =
      !dataOverride && editorInstance ? editorInstance.getJSON() : baseData.contentJson;
    const currentData = {
      ...baseData,
      content: latestContent,
      contentJson: latestContentJson,
    };

    if (!currentData.title) {
      showToast("Title is missing", "error");
      return;
    }
    if (!currentData.slug) {
      showToast("Slug is missing", "error");
      return;
    }
    const finalStatus = targetStatus || currentData.status;
    if (finalStatus === "published" && contentType === "post") {
      if (!currentData.image) {
        showToast("Cover Image is missing", "error");
        return;
      }
      if (!currentData.excerpt) {
        showToast("Excerpt is missing", "error");
        return;
      }
    }
    setIsSubmitting(true);
    try {
      const endpointBase = contentType === 'note' ? '/api/writers-hub/notes' : '/api/posts';
      const url = isEdit ? `${endpointBase}/${initialData._id}` : endpointBase;
      const method = isEdit ? "PATCH" : "POST";
      const submitData = {
        ...currentData,
        status: finalStatus,
        tags:
          typeof currentData.tags === "string"
            ? currentData.tags
                .split(",")
                .map((t: string) => t.trim())
                .filter(Boolean)
            : currentData.tags,
        seoTitle: currentData.seoTitle || currentData.title,
        seoDescription: currentData.seoDescription || currentData.excerpt,
        ogImage: currentData.ogImage || currentData.image,
        // Keep blank lesson canonical blank in storage so lesson generateMetadata resolves /courses/{courseSlug}/{lessonSlug}
        canonicalUrl:
          contentType === "note"
            ? currentData.canonicalUrl || ""
            : currentData.canonicalUrl ||
              `${window.location.origin}/blog/${currentData.slug}`,
        // Ensure date is sent as ISO String (UTC) if it exists
        scheduledPublishDate: currentData.scheduledPublishDate
          ? new Date(currentData.scheduledPublishDate).toISOString()
          : undefined,
        resources: currentData.resources || [],
      };
      const res = await fetch(url, {
        method: method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(submitData),
      });
      if (res.ok) {
        const data = await res.json();
        const wasPublished = currentData.status === "published" && isEdit;
        setIsDirty(false);
        setFormData((prev) => ({
          ...prev,
          content: latestContent,
          contentJson: latestContentJson,
          status: finalStatus,
        }));
        const storageKey = `${contentType}_draft_${isEdit ? initialData?._id : tempDraftId || "new"}`;
        localStorage.removeItem(storageKey);
        const editPath = `/writers-hub/editor?id=${data._id}&type=${contentType}`;
        const statusVerb =
          finalStatus === "published"
            ? wasPublished
              ? "Updated"
              : "Published"
            : "Saved";
        showToast(
          `${contentType === 'note' ? 'Note' : 'Post'} ${statusVerb} successfully!`,
          "success",
        );
        if (!isEdit && data._id) {
          router.replace(editPath);
        }
        router.refresh();
      } else {
        const error = await res.json();
        showToast(error.error || "Failed to save", "error");
      }
    } catch (err) {
      console.error(err);
      showToast("Something went wrong", "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmitRef = useRef(handleSubmit);
  handleSubmitRef.current = handleSubmit;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        handleSubmitRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const openMediaModal = (field: "image" | "ogImage" | "content") => {
    setTargetImageField(field);
    setIsMediaModalOpen(true);
  };

  const selectMediaItem = (url: string) => {
    if (targetImageField === "content") {
      editorInstance?.chain().focus().setImage({ src: url }).run();
    } else {
      setFormData((prev) => ({ ...prev, [targetImageField]: url }));
    }
    setIsMediaModalOpen(false);
  };

  const handlePreview = () => {
    if (contentType === "note") {
      // In-editor visual preview snapshot (never routes to /blog or saves/publishes)
      const latestHtml = editorInstance?.getHTML?.() ?? formData.content ?? "";
      const latestJson = (editorInstance?.getJSON?.() ?? formData.contentJson ?? null) as LessonJsonNode | null;
      const chapterObj = chapters.find(
        (c: { _id?: string; id?: string; name?: string }) =>
          String(c._id || c.id || "") === String(formData.chapter || ""),
      );
      setNotePreviewSnapshot({
        title: formData.title || "",
        excerpt: formData.excerpt || "",
        chapterName: chapterObj?.name || "",
        coverImage: formData.image || "",
        content: latestHtml,
        contentJson: latestJson,
        isFreePreview: Boolean(formData.isFreePreview),
        resources: Array.isArray(formData.resources) ? formData.resources : [],
      });
      return;
    }
    if (!formData.slug) {
      showToast("Please add a URL slug first.", "error");
      return;
    }
    if (!isEdit && !initialData?._id) {
      showToast(
        "Please 'Save Draft' at least once to generate a preview.",
        "error",
      );
      return;
    }
    window.open(`/blog/${formData.slug}`, "_blank");
  };

  const handleScheduleConfirm = async (dateStr: string) => {
    setFormData((prev) => ({ ...prev, scheduledPublishDate: dateStr }));
    // We need to wait for state update or pass it directly. PASS DIRECTLY is safer.
    // However, handleSubmit uses formData.
    // So we will modify handleSubmit to accept overrides, or just leverage setFormData callback and a useEffect?
    // Better: create a dedicated submit function that takes overrides.
    // OR: just hacking it by manually merging in handleSubmit? No.
    // Simplest: Update form data, then call submit.
    // BUT React state updates are async.
    // So:
    const dataWithSchedule = { ...formData, scheduledPublishDate: dateStr };
    try {
      setIsSubmitting(true);
      // Duplicate the submit logic essentially, or refactor handleSubmit to take data?
      // Refactoring handleSubmit is best practice.
      // Let's refactor handleSubmit to accept optional data override.
      await handleSubmit("scheduled", dataWithSchedule);
      setIsScheduleModalOpen(false);
    } catch (e) {
      console.error(e);
      setIsSubmitting(false);
    }
  };

  const filteredMedia = mediaLibrary.filter((item) =>
    item.filename.toLowerCase().includes(mediaSearchTerm.toLowerCase()),
  );

  return (
    <div className="max-w-[1600px] mx-auto pb-20 font-sans animate-fade-in relative">
      <AnimatePresence>
        {isMediaModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-zinc-900 border border-zinc-800 w-full max-w-4xl h-[80vh] rounded-2xl flex flex-col overflow-hidden shadow-2xl"
            >
              <div className="p-4 border-b border-zinc-800 flex justify-between items-center bg-zinc-950">
                <h3 className="font-bold text-white flex items-center gap-2">
                  <ImageIcon size={18} className="text-accent" />
                  Select Media
                </h3>
                <button
                  onClick={() => setIsMediaModalOpen(false)}
                  className="p-2 hover:bg-zinc-800 rounded-full transition-colors"
                >
                  <X size={20} className="text-zinc-500" />
                </button>
              </div>

              <div className="p-4 border-b border-zinc-800 flex gap-4 bg-zinc-900">
                <div className="relative flex-1">
                  <Search
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500"
                    size={16}
                  />
                  <input
                    type="text"
                    placeholder="Search media..."
                    value={mediaSearchTerm}
                    onChange={(e) => setMediaSearchTerm(e.target.value)}
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-lg pl-10 pr-4 py-2 text-sm text-white focus:outline-none focus:border-accent/50"
                  />
                </div>
                <input
                  type="file"
                  id="modal-upload"
                  className="hidden"
                  accept="image/*"
                  multiple
                  onChange={async (e) => {
                    const files = e.target.files;
                    if (!files || files.length === 0) return;
                    for (let i = 0; i < files.length; i++) {
                      const file = files[i];
                      const url = await uploadFile(file);
                      if (url) {
                        setMediaLibrary((prev) => [
                          {
                            _id: `temp-${Date.now()}-${i}`,
                            url,
                            filename: file.name,
                          },
                          ...prev,
                        ]);
                      }
                    }
                  }}
                />
                <label
                  htmlFor="modal-upload"
                  className="bg-white text-black px-4 py-2 rounded-lg text-sm font-bold cursor-pointer hover:bg-zinc-200 transition-colors flex items-center gap-2"
                >
                  {uploading ? "Uploading..." : "Upload New"}
                </label>
              </div>

              <div className="flex-1 overflow-y-auto p-6 bg-zinc-950/50">
                {loadingMedia ? (
                  <div className="text-center py-20 text-zinc-500">
                    Loading media library...
                  </div>
                ) : (
                  <div className="grid grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                    {filteredMedia.map((item) => (
                      <div
                        key={item._id}
                        onClick={() => selectMediaItem(item.url)}
                        className="aspect-square relative group cursor-pointer border-2 border-transparent hover:border-accent rounded-xl overflow-hidden bg-black/50"
                      >
                        <img
                          src={item.url}
                          alt={item.filename}
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors" />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="p-4 border-t border-zinc-800 bg-zinc-900 flex gap-2">
                <input
                  type="text"
                  placeholder="Or paste URL here..."
                  value={manualImageUrl}
                  onChange={(e) => setManualImageUrl(e.target.value)}
                  className="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-2 text-sm text-white"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (manualImageUrl) selectMediaItem(manualImageUrl);
                  }}
                >
                  Use URL
                </Button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <EditorHeader
        contentType={contentType}
        isEdit={isEdit}
        status={formData.status}
        isDirty={isDirty}
        isZenMode={isZenMode}
        setIsZenMode={setIsZenMode}
        setShowGuide={setShowGuide}
        onPreview={handlePreview}
        onSubmitStatus={(status) => handleSubmit(status)}
        onScheduleConfirm={handleScheduleConfirm}
        onValidate={() => {
          if (!formData.title) {
            showToast("Title is missing", "error");
            return false;
          }
          if (!formData.slug) {
            showToast("Slug is missing", "error");
            return false;
          }
          if (contentType === "post" && !formData.image) {
            showToast("Cover Image is missing", "error");
            return false;
          }
          if (contentType === "post" && !formData.excerpt) {
            showToast("Excerpt is missing", "error");
            return false;
          }
          if (contentType === "note") {
            const checklist = evaluateLessonPublishChecklist({
              title: formData.title,
              slug: formData.slug,
              subject: formData.subject,
              chapter: formData.chapter,
              content: editorInstance?.getHTML?.() ?? formData.content,
              contentJson: (editorInstance?.getJSON?.() ?? formData.contentJson) as LessonJsonNode | null,
              resources: formData.resources,
              status: "published",
              order: Number(formData.order),
              canonicalUrl: formData.canonicalUrl,
              isExistingUnassigned: Boolean(isEdit && !initialData?.chapter && (initialData?.status === "published" || initialData?.status === "scheduled")),
            });
            if (checklist.blockers.length > 0) {
              setShowChecklist(true);
              showToast(`Before publishing: ${checklist.blockers[0].label} is required`, "error");
              return false;
            }
          }
          return true;
        }}
        isSubmitting={isSubmitting}
        router={router}
        onHistory={() => setShowRevisions(true)}
        showHistory={isEdit}
        isSuperAdmin={isSuperAdmin}
      />

      {contentType === "note" && !isZenMode && (() => {
        const checklist = evaluateLessonPublishChecklist({
          title: formData.title,
          slug: formData.slug,
          subject: formData.subject,
          chapter: formData.chapter,
          content: formData.content,
          contentJson: formData.contentJson as LessonJsonNode | null,
          resources: formData.resources,
          status: formData.status,
          scheduledPublishDate: formData.scheduledPublishDate,
          order: Number(formData.order),
          canonicalUrl: formData.canonicalUrl,
          isExistingUnassigned: Boolean(isEdit && !initialData?.chapter && (initialData?.status === "published" || initialData?.status === "scheduled")),
        });
        return (
          <div className="mb-6 rounded-xl border border-white/10 bg-zinc-950/60 px-4 py-3 text-xs">
            <button
              type="button"
              onClick={() => setShowChecklist((v) => !v)}
              className="w-full flex items-center justify-between gap-3 text-left"
              aria-expanded={showChecklist}
            >
              <span className="font-semibold text-zinc-200">
                Before publishing
              </span>
              <span className="flex items-center gap-2 font-mono text-[11px]">
                <span className={checklist.blockers.length > 0 ? "text-red-400" : "text-emerald-400"}>
                  {checklist.blockers.length === 0 ? "Ready" : `${checklist.blockers.length} required`}
                </span>
                {checklist.warnings.length > 0 && (
                  <span className="text-amber-400">
                    · {checklist.warnings.length} warning{checklist.warnings.length > 1 ? "s" : ""}
                  </span>
                )}
              </span>
            </button>
            {showChecklist && (
              <ul className="mt-3 pt-3 border-t border-white/10 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {checklist.items.map((item) => (
                  <li key={item.key} className="flex items-start gap-2">
                    <span className={item.ok ? "text-emerald-400" : item.level === "blocker" ? "text-red-400" : "text-amber-400"}>
                      {item.ok ? "✓" : item.level === "blocker" ? "✕" : "!"}
                    </span>
                    <span className="text-zinc-300">
                      {item.label}
                      {item.detail && <span className="block text-[10px] text-zinc-500">{item.detail}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })()}

      <RevisionsModal
        isOpen={showRevisions}
        onClose={() => setShowRevisions(false)}
        postId={initialData?._id}
        onRestore={handleRevisionRestore}
      />

      <RestoreDraftPrompt
        show={showRestorePrompt}
        onDiscard={discardRestore}
        onRestore={confirmRestore}
      />

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_300px] gap-8">
        {/* Main Editor Column */}
        <div className={isZenMode ? "" : "space-y-8"}>
          {!isZenMode ? (
            <>
              <EditorMain
                formData={formData}
                handleChange={handleChange}
                generateSlug={generateSlug}
                contentType={contentType}
              />

              <RichTextEditor
                ref={editorRef}
                value={formData.content}
                onChange={handleContentChange}
                placeholder="Start writing your story..."
                className="h-[75vh] min-h-[500px]"
                onImageUpload={uploadFile}
                onEditorReady={setEditorInstance}
              />

              {/* SEO Metadata Settings */}
              <EditorSEO
                formData={formData}
                handleChange={handleChange}
                openMediaModal={openMediaModal}
                contentType={contentType}
              />
            </>
          ) : (
            <ZenModeOverlay isZenMode={isZenMode}>
              <RichTextEditor
                ref={editorRef}
                value={formData.content}
                onChange={handleContentChange}
                placeholder="Write something amazing..."
                className="h-full border-none bg-transparent"
                onImageUpload={uploadFile}
                onEditorReady={setEditorInstance}
                saveStatus={
                  isSubmitting ? "saving" : isDirty ? "unsaved" : "saved"
                }
                onSave={() => handleSubmit()}
                onToggleZenMode={() => setIsZenMode(false)}
                isZenMode={true}
                title={formData.title}
                onTitleChange={(val) => {
                  setFormData((prev) => ({ ...prev, title: val }));
                  setIsDirty(true);
                }}
              />
            </ZenModeOverlay>
          )}
        </div>

        {!isZenMode && (
          <EditorSidebar
            contentType={contentType}
            formData={formData}
            handleChange={handleChange}
            categories={categories}
            loadingCategories={loadingCategories}
            subjects={subjects}
            loadingSubjects={loadingSubjects}
            chapters={chapters}
            setChapters={setChapters}
            loadingChapters={loadingChapters}
            users={users}
            isSuperAdmin={isSuperAdmin}
            tagInput={tagInput}
            setTagInput={setTagInput}
            handleTagKeyDown={handleTagKeyDown}
            removeTag={removeTag}
            openMediaModal={openMediaModal}
            editorInstance={editorInstance}
            showSeoPreview={showSeoPreview}
            setShowSeoPreview={setShowSeoPreview}
            setFormData={setFormData}
            setIsDirty={setIsDirty}
            onCategoryAdd={(newCat) => {
              setCategories((prev) =>
                [...prev, newCat].sort((a, b) => a.name.localeCompare(b.name)),
              );
              setFormData((prev) => ({ ...prev, category: newCat._id }));
              setIsDirty(true);
            }}
          />
        )}
      </div>
      <EditorGuide isOpen={showGuide} onClose={() => setShowGuide(false)} />

      {contentType === "note" && (
        <NotePreviewModal
          open={Boolean(notePreviewSnapshot)}
          snapshot={notePreviewSnapshot}
          onClose={() => setNotePreviewSnapshot(null)}
        />
      )}
    </div>
  );
}
