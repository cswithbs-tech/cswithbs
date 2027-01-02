"use client";

import {
  X,
  ImageIcon,
  Search,
  Plus,
  HelpCircle,
  Loader2,
  FileText,
  Trash2,
  Paperclip,
  Download,
  ExternalLink,
  BookOpen,
  Upload,
} from "lucide-react";
import { TableOfContents } from "@/app/components/editor/components/TableOfContents";
import { useState } from "react";
import { useToast } from "@/app/context/ToastContext";

interface EditorSidebarProps {
  formData: any;
  handleChange: (e: any) => void;
  categories: any[];
  loadingCategories: boolean;
  users: any[];
  isSuperAdmin: boolean;
  tagInput: string;
  setTagInput: (val: string) => void;
  handleTagKeyDown: (e: any) => void;
  removeTag: (tag: string) => void;
  openMediaModal: (field: "image" | "ogImage" | "content") => void;
  editorInstance: any;
  showSeoPreview: boolean;
  setShowSeoPreview: (val: boolean) => void;
  setFormData: (fn: (prev: any) => any) => void;
  setIsDirty: (val: boolean) => void;
  onCategoryAdd: (cat: any) => void;
  contentType?: 'post' | 'note';
  subjects?: any[];
  loadingSubjects?: boolean;
  chapters?: any[];
  setChapters?: React.Dispatch<React.SetStateAction<any[]>>;
  loadingChapters?: boolean;
}

export function EditorSidebar({
  formData,
  handleChange,
  categories,
  loadingCategories,
  users,
  isSuperAdmin,
  tagInput,
  setTagInput,
  handleTagKeyDown,
  removeTag,
  openMediaModal,
  editorInstance,
  showSeoPreview,
  setShowSeoPreview,
  setFormData,
  setIsDirty,
  onCategoryAdd,
  contentType = 'post',
  subjects = [],
  loadingSubjects = false,
  chapters = [],
  setChapters,
  loadingChapters = false,
}: EditorSidebarProps) {
  const { showToast } = useToast();
  const [isCatModalOpen, setIsCatModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [newCatGenre, setNewCatGenre] = useState("");
  const [isCreatingCat, setIsCreatingCat] = useState(false);

  // PDF & Study Material Attachments State (for Notes)
  const [showAddResource, setShowAddResource] = useState(false);
  const [newResTitle, setNewResTitle] = useState("");
  const [newResUrl, setNewResUrl] = useState("");
  const [newResType, setNewResType] = useState<"PDF" | "Document" | "Link">("PDF");
  const [newResPremium, setNewResPremium] = useState(false);
  const [isUploadingRes, setIsUploadingRes] = useState(false);

  const currentChapter = chapters?.find(
    (c: any) => (c._id || c.id)?.toString() === formData.chapter?.toString()
  );
  const availableChapterResources = (currentChapter?.resources || []).filter(
    (chRes: any) =>
      !(formData.resources || []).some(
        (r: any) => r.url === chRes.url || r.title === chRes.title
      )
  );

  const handleAttachFromChapter = (chRes: any) => {
    const updated = [
      ...(formData.resources || []),
      {
        title: chRes.title,
        type: chRes.type || "PDF",
        url: chRes.url,
        isPremium: Boolean(chRes.isPremium),
      },
    ];
    setFormData((prev: any) => ({ ...prev, resources: updated }));
    setIsDirty(true);
    showToast(`Attached "${chRes.title}" to this note!`, "success");
  };

  const handleRemoveResource = (index: number) => {
    const updated = [...(formData.resources || [])];
    updated.splice(index, 1);
    setFormData((prev: any) => ({ ...prev, resources: updated }));
    setIsDirty(true);
  };

  const syncResourceToChapter = async (resource: any) => {
    if (!formData.chapter) return;
    try {
      const chapterId = formData.chapter;
      const targetChapter = chapters?.find(
        (c: any) => (c._id || c.id)?.toString() === chapterId.toString()
      );
      const existingResources = targetChapter?.resources || [];
      const alreadyExists = existingResources.some(
        (r: any) => r.url === resource.url || (r.title && r.title.toLowerCase() === resource.title.toLowerCase())
      );

      if (!alreadyExists) {
        const updatedResources = [...existingResources, resource];
        const res = await fetch(`/api/writers-hub/chapters/${chapterId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ resources: updatedResources }),
        });
        if (res.ok) {
          const updatedChapter = await res.json();
          if (targetChapter) {
            targetChapter.resources = updatedChapter.resources || updatedResources;
          }
          if (setChapters) {
            setChapters((prev: any[]) =>
              prev.map((c: any) =>
                (c._id || c.id)?.toString() === chapterId.toString()
                  ? { ...c, resources: updatedChapter.resources || updatedResources }
                  : c
              )
            );
          }
        }
      }
    } catch (err) {
      console.warn("Failed to sync resource to chapter", err);
    }
  };

  const handleUploadCustomResource = async (file: File) => {
    if (!newResTitle.trim()) {
      showToast("Please enter a title for the material", "error");
      return;
    }
    setIsUploadingRes(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("folder", "resources");
      const res = await fetch("/api/upload", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok || !json.url) throw new Error(json.error || "Upload failed");

      // Check if already attached to this note
      if (
        (formData.resources || []).some(
          (r: any) =>
            r.url === json.url ||
            (r.title && r.title.toLowerCase() === newResTitle.trim().toLowerCase())
        )
      ) {
        showToast("This material is already attached to this note", "info");
        setIsUploadingRes(false);
        return;
      }

      const fileType = file.name.toLowerCase().endsWith(".pdf") ? "PDF" : "Document";
      const newResource = {
        title: newResTitle.trim(),
        type: fileType,
        url: json.url,
        isPremium: newResPremium,
      };

      const updated = [...(formData.resources || []), newResource];
      setFormData((prev: any) => ({ ...prev, resources: updated }));
      setIsDirty(true);

      // Two-way sync: Add to Chapter in MongoDB so it shows on Curriculum page and is available for other notes
      await syncResourceToChapter(newResource);

      setNewResTitle("");
      setNewResUrl("");
      setShowAddResource(false);

      if (json.isExisting) {
        showToast(
          "Reused existing file from Media Library & synced to curriculum!",
          "info"
        );
      } else {
        showToast(
          "PDF material attached to note & synced to curriculum!",
          "success"
        );
      }
    } catch (err: any) {
      showToast(err.message || "Failed to upload file", "error");
    } finally {
      setIsUploadingRes(false);
    }
  };

  const handleAddUrlResource = async () => {
    if (!newResTitle.trim() || !newResUrl.trim()) {
      showToast("Title and URL are required", "error");
      return;
    }

    if (
      (formData.resources || []).some(
        (r: any) =>
          r.url === newResUrl.trim() ||
          (r.title && r.title.toLowerCase() === newResTitle.trim().toLowerCase())
      )
    ) {
      showToast("This material is already attached to this note", "info");
      return;
    }

    const newResource = {
      title: newResTitle.trim(),
      type: newResType,
      url: newResUrl.trim(),
      isPremium: newResPremium,
    };

    const updated = [...(formData.resources || []), newResource];
    setFormData((prev: any) => ({ ...prev, resources: updated }));
    setIsDirty(true);

    // Two-way sync to Chapter
    await syncResourceToChapter(newResource);

    setNewResTitle("");
    setNewResUrl("");
    setShowAddResource(false);
    showToast("Material attached to note & synced to curriculum!", "success");
  };

  const handleCreateCategory = async () => {
    if (!newCatName || !newCatGenre) {
      showToast("Name and Genre are required", "error");
      return;
    }

    setIsCreatingCat(true);
    try {
      const res = await fetch("/api/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newCatName,
          genre: newCatGenre,
          language: (formData as any).language || "English",
        }),
      });

      if (res.ok) {
        const newCat = await res.json();
        onCategoryAdd(newCat);
        setIsCatModalOpen(false);
        setNewCatName("");
        setNewCatGenre("");
        showToast("Category created!", "success");
      } else {
        const err = await res.json();
        showToast(err.error || "Failed to create category", "error");
      }
    } catch (e) {
      console.error(e);
      showToast("Error creating category", "error");
    } finally {
      setIsCreatingCat(false);
    }
  };

  return (
    <div className="space-y-6 sticky top-24 h-fit">
      {contentType !== 'note' && <TableOfContents editor={editorInstance} floating={false} />}
      <div className="bg-card border border-white/5 rounded-xl p-4 space-y-4">
        <div>
          <label className="block text-xs font-bold text-zinc-500 uppercase tracking-wider mb-2">
            Publishing
          </label>
          <div className="space-y-3">
            {contentType === 'post' ? (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-[13px] font-medium text-zinc-300">
                    Category
                  </label>
                  <div className="flex items-center gap-2">
                    <div
                      className="cursor-help text-zinc-500 hover:text-white transition-colors"
                      title="Create a new category if it doesn't exist"
                    >
                      <HelpCircle size={14} />
                    </div>
                    <button
                      onClick={() => setIsCatModalOpen(true)}
                      className="text-xs bg-accent/10 text-accent hover:bg-accent hover:text-black border border-accent/20 px-2 py-0.5 rounded transition-all flex items-center gap-1 font-bold"
                    >
                      <Plus size={12} /> New
                    </button>
                  </div>
                </div>
                <select
                  name="category"
                  value={formData.category || ""}
                  onChange={handleChange}
                  className="w-full bg-[#121212] border border-white/10 rounded-md px-3 py-1.5 text-white text-[13px] focus:outline-none focus:border-accent/50 transition-colors"
                >
                  <option value="" disabled>
                    Select Category
                  </option>
                  {loadingCategories ? (
                    <option disabled>Loading...</option>
                  ) : (
                    categories.map((cat) => (
                      <option key={cat._id} value={cat._id}>
                        {cat.name}
                      </option>
                    ))
                  )}
                </select>
              </div>
            ) : (
              <div>
                <label className="block text-[13px] font-medium text-zinc-300 mb-1.5">
                  Course
                </label>
                <select
                  name="subject"
                  value={formData.subject || ""}
                  onChange={handleChange}
                  className="w-full bg-[#121212] border border-white/10 rounded-md px-3 py-1.5 text-white text-[13px] focus:outline-none focus:border-accent/50 transition-colors"
                >
                  <option value="" disabled>
                    Select Course
                  </option>
                  {loadingSubjects ? (
                    <option disabled>Loading...</option>
                  ) : (
                    subjects?.map((subj) => (
                      <option key={subj._id} value={subj._id}>
                        {subj.name}
                      </option>
                    ))
                  )}
                </select>
              </div>
            )}

            {contentType === 'note' && (
              <>
                <div>
                  <label className="block text-[13px] font-medium text-zinc-300 mb-1.5">
                    Module
                  </label>
                  <select
                    name="chapter"
                    value={formData.chapter || ""}
                    onChange={handleChange}
                    className="w-full bg-[#121212] border border-white/10 rounded-md px-3 py-1.5 text-white text-[13px] focus:outline-none focus:border-accent/50 transition-colors"
                  >
                    <option value="" disabled={formData.status !== "draft"}>
                      {formData.status === "draft" ? "No module (draft only)" : "Select Module"}
                    </option>
                    {loadingChapters ? (
                      <option disabled>Loading...</option>
                    ) : (
                      chapters?.map((chap) => (
                        <option key={chap._id} value={chap._id}>
                          {chap.order}. {chap.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-zinc-300 mb-1.5">
                    Order in Module
                  </label>
                  <input
                    type="number"
                    name="order"
                    value={formData.order || 0}
                    onChange={handleChange}
                    className="w-full bg-[#121212] border border-white/10 rounded-md px-3 py-1.5 text-white text-[13px] focus:outline-none focus:border-accent/50 transition-colors"
                  />
                </div>
              </>
            )}

            {/* Author Assignment - Super Admin & Admin */}
            {isSuperAdmin && (
              <div>
                <label className="block text-[13px] font-medium text-zinc-300 mb-1.5">
                  Author (Admin)
                </label>
                <select
                  name="author"
                  value={formData.author}
                  onChange={handleChange}
                  className="w-full bg-[#121212] border border-white/10 rounded-md px-3 py-1.5 text-white text-[13px] focus:outline-none focus:border-accent/50 transition-colors"
                >
                  <option value="" disabled>
                    Select Author
                  </option>
                  {formData.author && !users.some((u) => (u._id || u.id)?.toString() === formData.author?.toString()) && (
                    <option value={formData.author}>
                      Current Assigned Author
                    </option>
                  )}
                  {users.map((user) => {
                    const uRoles = Array.isArray(user.roles) ? user.roles : (user.roles ? [user.roles] : (user.role ? [user.role] : []));
                    const uId = (user._id || user.id)?.toString();
                    return (
                      <option key={uId} value={uId}>
                        {user.name} ({uRoles.length > 0 ? uRoles.join(', ') : 'USER'})
                      </option>
                    );
                  })}
                </select>
              </div>
            )}

            <div>
              <label className="block text-[13px] font-medium text-zinc-300 mb-1.5">
                Language
              </label>
              <div className="w-full bg-[#121212] border border-white/10 rounded-md px-3 py-1.5 text-zinc-400 text-[13px] cursor-not-allowed">
                English
              </div>
            </div>
            <div>
              <label className="block text-[13px] font-medium text-zinc-300 mb-1.5">
                Tags
              </label>
              <div className="flex flex-wrap gap-2 bg-[#121212] border border-white/10 rounded-md p-2 min-h-[42px] focus-within:border-accent/50 transition-colors">
                {formData.tags &&
                  (typeof formData.tags === "string"
                    ? formData.tags.split(",")
                    : Array.isArray(formData.tags)
                      ? formData.tags
                      : []
                  )
                    .map((tag: any) =>
                      typeof tag === "string" ? tag.trim() : "",
                    )
                    .filter(Boolean)
                    .map((tag: string, i: number) => (
                      <span
                        key={i}
                        className="bg-white/10 text-zinc-200 text-xs px-2 py-1 rounded flex items-center gap-1 group"
                      >
                        {tag}
                        <button
                          onClick={() => removeTag(tag)}
                          className="hover:text-red-400 opacity-50 group-hover:opacity-100"
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                <input
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={handleTagKeyDown}
                  placeholder={formData.tags ? "" : "Add tags..."}
                  className="bg-transparent border-none text-white text-sm focus:ring-0 p-0 min-w-[80px] flex-1"
                />
              </div>
              <p className="text-[10px] text-zinc-500 mt-1">
                Press Enter or Comma to add tag
              </p>
            </div>
            
            {/* isFreePreview Toggle */}
            <div className="flex items-center gap-2 pt-2">
              <input
                type="checkbox"
                id="isFreePreview"
                checked={formData.isFreePreview || false}
                onChange={(e) => {
                  setFormData((p) => ({
                    ...p,
                    isFreePreview: e.target.checked,
                  }));
                  setIsDirty(true);
                }}
                className="rounded bg-[#121212] border-white/10"
              />
              <label htmlFor="isFreePreview" className="text-sm text-zinc-300">
                Free Preview (Guest Access)
              </label>
            </div>
            {contentType !== 'note' && (
              <div className="flex items-center gap-2 pt-2">
                <input
                  type="checkbox"
                  id="featured"
                  checked={formData.featured}
                  onChange={(e) => {
                    setFormData((p) => ({
                      ...p,
                      featured: e.target.checked,
                    }));
                    setIsDirty(true);
                  }}
                  className="rounded bg-[#121212] border-white/10"
                />
                <label htmlFor="featured" className="text-sm text-zinc-300">
                  Featured Post
                </label>
              </div>
            )}
          </div>
        </div>

        {contentType !== 'note' && (
        <div className="pt-4 border-t border-white/5">
          <label className="block text-xs font-bold text-zinc-500 uppercase tracking-wider mb-2">
            Featured Asset
          </label>
          <div className="space-y-3">
            {/* Image Preview */}
            <div
              className="relative border border-dashed border-white/10 rounded-md h-40 flex flex-col items-center justify-center overflow-hidden bg-black/20 group cursor-pointer hover:border-accent/50 transition-all"
              onClick={() => openMediaModal("image")}
            >
              {formData.image ? (
                <>
                  <img
                    src={formData.image}
                    className="w-full h-full object-cover"
                    alt="Featured"
                  />
                  <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                    <span className="text-xs font-bold text-white">
                      Change Image
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <ImageIcon className="text-zinc-600 mb-2" />
                  <span className="text-xs text-zinc-500">Select Image</span>
                </>
              )}
            </div>
          </div>
        </div>
        )}
      </div>

      {contentType === "note" && (
        <div className="bg-card border border-white/5 rounded-xl p-4 space-y-4">
          <div className="flex items-center justify-between">
            <label className="block text-xs font-bold text-zinc-500 uppercase tracking-wider flex items-center gap-1.5">
              <BookOpen size={14} className="text-accent" />
              Study Materials (PDF)
            </label>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-white/5 text-zinc-400 border border-white/10">
              {formData.resources?.length || 0} attached
            </span>
          </div>

          {/* List of currently attached resources */}
          {formData.resources && formData.resources.length > 0 ? (
            <div className="space-y-2">
              {formData.resources.map((res: any, idx: number) => (
                <div
                  key={idx}
                  className="flex items-center justify-between p-2.5 rounded-lg bg-white/[0.02] border border-white/5 hover:border-white/10 text-xs text-white group/item transition-colors"
                >
                  <div className="flex items-center gap-2.5 min-w-0 pr-2">
                    <div className="w-6 h-6 rounded bg-red-500/10 border border-red-500/20 text-red-400 flex items-center justify-center shrink-0">
                      <FileText size={12} />
                    </div>
                    <div className="min-w-0">
                      <p className="font-medium truncate text-[12px]">{res.title}</p>
                      <p className="text-[10px] text-zinc-500 font-mono">
                        {res.type || "PDF"} {res.isPremium && "• Premium"}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveResource(idx)}
                    className="text-zinc-500 hover:text-red-400 p-1 rounded hover:bg-white/5 transition-colors shrink-0"
                    title="Remove from this note"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-zinc-500 italic py-2">
              No PDFs attached to this note yet. Only attach materials specific to this lesson.
            </p>
          )}

          {/* Quick attach from Module resources */}
          {availableChapterResources.length > 0 && (
            <div className="pt-2 border-t border-white/5 space-y-2">
              <p className="text-[11px] font-bold text-zinc-400 uppercase tracking-wider flex items-center gap-1">
                <Paperclip size={11} className="text-accent" />
                Available from Module:
              </p>
              <div className="space-y-1.5">
                {availableChapterResources.map((chRes: any, i: number) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => handleAttachFromChapter(chRes)}
                    className="w-full text-left p-2 rounded-lg bg-accent/5 hover:bg-accent/15 border border-accent/20 hover:border-accent/40 text-xs text-zinc-200 hover:text-white flex items-center justify-between transition-all group"
                  >
                    <span className="truncate pr-2 font-medium">
                      + Attach &quot;{chRes.title}&quot;
                    </span>
                    <span className="text-[9px] font-mono text-accent uppercase font-bold shrink-0">
                      {chRes.type || "PDF"}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Add / Upload Custom Resource Modal/Form */}
          {!showAddResource ? (
            <button
              type="button"
              onClick={() => setShowAddResource(true)}
              className="w-full py-2 px-3 rounded-lg border border-dashed border-zinc-700 hover:border-accent/50 text-xs font-semibold text-zinc-400 hover:text-accent hover:bg-accent/5 flex items-center justify-center gap-1.5 transition-all"
            >
              <Plus size={14} /> Attach New PDF / Document
            </button>
          ) : (
            <div className="p-3 rounded-xl bg-zinc-900/90 border border-white/10 space-y-3 animate-in fade-in slide-in-from-top-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-white">Attach New Material</span>
                <button
                  type="button"
                  onClick={() => setShowAddResource(false)}
                  className="text-zinc-500 hover:text-white"
                >
                  <X size={14} />
                </button>
              </div>

              <div>
                <label className="text-[11px] text-zinc-400 block mb-1">Title *</label>
                <input
                  type="text"
                  value={newResTitle}
                  onChange={(e) => setNewResTitle(e.target.value)}
                  placeholder="e.g. BS Sir's Unit-1 Q&A PDF"
                  className="w-full bg-[#121212] border border-white/10 rounded-md px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-accent"
                />
              </div>

              <div>
                <label className="text-[11px] text-zinc-400 block mb-1">Upload PDF File</label>
                <input
                  type="file"
                  accept=".pdf,.doc,.docx"
                  disabled={isUploadingRes}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUploadCustomResource(f);
                  }}
                  className="w-full text-[11px] text-zinc-400 file:mr-2 file:py-1 file:px-2.5 file:rounded file:border-0 file:text-[11px] file:font-semibold file:bg-accent file:text-black hover:file:bg-accent/90 cursor-pointer"
                />
                {isUploadingRes && (
                  <p className="text-[10px] text-accent mt-1 flex items-center gap-1 animate-pulse">
                    <Loader2 size={10} className="animate-spin" /> Uploading to Cloudinary...
                  </p>
                )}
              </div>

              <div className="pt-1">
                <label className="text-[11px] text-zinc-400 block mb-1">Or paste URL</label>
                <input
                  type="text"
                  value={newResUrl}
                  onChange={(e) => setNewResUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full bg-[#121212] border border-white/10 rounded-md px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-accent"
                />
              </div>

              <div className="pt-1 space-y-1">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    id="resPremiumCheck"
                    checked={newResPremium}
                    onChange={(e) => setNewResPremium(e.target.checked)}
                    className="rounded border-zinc-700 text-accent focus:ring-0 bg-black cursor-pointer"
                  />
                  <span className="text-xs font-medium text-zinc-300">
                    Mark as Premium Only
                  </span>
                </label>
                <p className="text-[10px] text-zinc-500 pl-5">
                  All study materials require student login by default. Check this only for exclusive/paid resources.
                </p>
              </div>

              {newResUrl && (
                <button
                  type="button"
                  onClick={handleAddUrlResource}
                  className="w-full py-1.5 bg-accent text-black text-xs font-bold rounded hover:bg-accent/90 transition-colors"
                >
                  Save URL Attachment
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {contentType !== 'note' && (
      <div className="bg-card border border-white/5 rounded-xl p-6">
        <div
          className="flex items-center justify-between cursor-pointer"
          onClick={() => setShowSeoPreview(!showSeoPreview)}
        >
          <h3 className="text-sm font-bold text-white">
            Google Search Preview
          </h3>
          <Search size={16} />
        </div>
        {showSeoPreview && (
          <div className="mt-4 pt-4 border-t border-white/5">
            <div className="bg-white rounded-md p-3 max-w-full overflow-hidden">
              <div className="flex items-center gap-2 mb-1">
                <div className="h-6 w-6 rounded-full bg-zinc-200"></div>
                <div>
                  <div className="text-[10px] text-zinc-800 font-bold">
                    CSwithBS
                  </div>
                  <div className="text-[8px] text-zinc-500">
                    https://cswithbs.com/blog/{formData.slug || "..."}
                  </div>
                </div>
              </div>
              <div className="text-[#1a0dab] text-[13px] font-medium hover:underline truncate">
                {formData.seoTitle || formData.title || "Post Title..."}
              </div>
              <div className="text-xs text-[#4d5156] mt-1 line-clamp-2">
                {formData.seoDescription ||
                  formData.excerpt ||
                  "Description..."}
              </div>
            </div>
          </div>
        )}
      </div>
      )}

      {/* CATEGORY MODAL - Black & Yellow Theme */}
      {isCatModalOpen && typeof document !== "undefined"
        ? // Use Portal to break out of sticky sidebar stacking context
          require("react-dom").createPortal(
            <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-black/80 backdrop-blur-sm animate-fade-in">
              <div
                className="bg-[#0a0a0a] border border-accent/30 w-full max-w-sm rounded-xl p-6 shadow-[0_0_50px_-12px_rgba(234,179,8,0.2)]"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex justify-between items-center mb-6">
                  <h3 className="text-lg font-bold text-white flex items-center gap-2">
                    <span className="text-accent">New Category</span>
                  </h3>
                  <button
                    onClick={() => setIsCatModalOpen(false)}
                    className="text-zinc-500 hover:text-white transition-colors"
                  >
                    <X size={20} />
                  </button>
                </div>

                <div className="space-y-4">
                  <div>
                    <label className="text-xs font-bold text-accent/80 uppercase tracking-widest mb-1.5 block">
                      Category Name
                    </label>
                    <input
                      type="text"
                      value={newCatName}
                      onChange={(e) => setNewCatName(e.target.value)}
                      placeholder="e.g. Quantum Computing"
                      className="w-full bg-[#121212] border border-white/10 focus:border-accent text-white rounded-md p-3 text-sm outline-none transition-colors"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-accent/80 uppercase tracking-widest mb-1.5 block">
                      Genre
                    </label>
                    <input
                      type="text"
                      value={newCatGenre}
                      onChange={(e) => setNewCatGenre(e.target.value)}
                      placeholder="e.g. Technology"
                      className="w-full bg-[#121212] border border-white/10 focus:border-accent text-white rounded-md p-3 text-sm outline-none transition-colors"
                    />
                  </div>

                  <div>
                    <label className="text-xs font-bold text-accent/80 uppercase tracking-widest mb-1.5 block">
                      Language
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        value={(formData as any).language || "English"}
                        disabled
                        className="w-full bg-[#121212] border border-white/10 text-zinc-400 rounded-md p-3 text-sm outline-none cursor-not-allowed"
                      />
                      <div className="absolute right-3 top-1/2 -translate-y-1/2 text-[10px] text-zinc-600">
                        (Inherited)
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 flex gap-3">
                    <button
                      onClick={() => setIsCatModalOpen(false)}
                      className="flex-1 py-3 text-sm font-bold text-zinc-400 hover:text-white hover:bg-white/5 rounded-md transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleCreateCategory}
                      disabled={isCreatingCat}
                      className="flex-1 py-3 bg-accent hover:bg-accent text-black text-sm font-bold rounded-md transition-colors flex items-center justify-center gap-2"
                    >
                      {isCreatingCat ? (
                        <Loader2 size={16} className="animate-spin" />
                      ) : (
                        "Create"
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
