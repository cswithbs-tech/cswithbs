import mongoose, { Schema, Document } from "mongoose";

export interface IGallery extends Document {
  title?: string;
  description?: string;
  imageUrl: string;
  publicId?: string; // from Cloudinary
  isActive: boolean;
  order: number;
  uploadedBy: mongoose.Types.ObjectId | { _id: string; name?: string; image?: string };
  createdAt: Date;
  updatedAt: Date;
}

const GallerySchema: Schema = new Schema(
  {
    title: { type: String, trim: true },
    description: { type: String, trim: true },
    imageUrl: { type: String, required: true },
    publicId: { type: String },
    isActive: { type: Boolean, default: true },
    order: { type: Number, default: 0 },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true }
);

GallerySchema.index({ isActive: 1, order: 1, createdAt: -1 });

export default mongoose.models.Gallery ||
  mongoose.model<IGallery>("Gallery", GallerySchema);
