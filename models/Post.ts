import mongoose, { Schema, Document } from "mongoose";

export interface IPost extends Document {
  title: string;
  slug: string;
  excerpt: string;
  content: string;
  contentJson?: Record<string, unknown>; // Added for JSON storage
  category: mongoose.Types.ObjectId | { _id: string; name?: string; slug?: string };
  language: string;
  image: string;
  author: mongoose.Types.ObjectId | { _id: string; name?: string; image?: string; email?: string };
  tags: string[];
  readTime: string;
  views: number;
  likes: number;
  featured: boolean;
  status: "draft" | "pending_approval" | "published" | "archived" | "scheduled";
  scheduledPublishDate?: Date;
  isFreePreview: boolean;
  isRestricted?: boolean; // Manual override for Data Wall access control
  // SEO Metadata
  seoTitle?: string;
  seoDescription?: string;
  canonicalUrl?: string;
  ogImage?: string;
  noindex?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const PostSchema: Schema = new Schema(
  {
    title: { type: String, required: true },
    slug: { type: String, required: true, unique: true },
    excerpt: { type: String, required: true },
    content: { type: String, required: true },
    contentJson: { type: Schema.Types.Mixed }, // Added for JSON storage (hybrid approach)
    category: { type: Schema.Types.ObjectId, ref: "Category", required: true },
    language: { type: String, default: "English" }, // Added language field
    image: { type: String, required: true },
    author: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    tags: { type: [String], default: [] },
    readTime: { type: String, required: true },
    views: { type: Number, default: 0 },
    likes: { type: Number, default: 0 },
    featured: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ["draft", "pending_approval", "published", "archived", "scheduled"],
      default: "draft",
    },
    // Schedule Field
    scheduledPublishDate: { type: Date },
    isFreePreview: { type: Boolean, default: false },
    isRestricted: { type: Boolean, default: undefined }, // null/undefined means fallback to tag logic
    // SEO Fields
    seoTitle: { type: String },
    seoDescription: { type: String },
    canonicalUrl: { type: String },
    ogImage: { type: String },
    noindex: { type: Boolean, default: false },
  },
  { timestamps: true },
);

PostSchema.index({ status: 1, scheduledPublishDate: 1, createdAt: -1 });
PostSchema.index({ category: 1, status: 1, createdAt: -1 });
PostSchema.index({ author: 1, status: 1, createdAt: -1 });
PostSchema.index({ status: 1, views: -1 });

// Prevent overwrite model error in development
export default mongoose.models.Post ||
  mongoose.model<IPost>("Post", PostSchema);
