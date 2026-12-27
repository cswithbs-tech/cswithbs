import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IMedia extends Document {
  url: string;
  publicId: string;
  filename: string;
  format: string;
  size: number;
  width: number;
  height: number;
  folder: string;
  contentHash?: string;
  altText?: string;
  uploadedBy?: mongoose.Types.ObjectId;
  createdAt: Date;
}

const MediaSchema: Schema = new Schema(
  {
    url: { type: String, required: true },
    publicId: { type: String, required: true, unique: true },
    filename: { type: String },
    format: { type: String },
    size: { type: Number }, // in bytes
    width: { type: Number },
    height: { type: Number },
    folder: { type: String, default: 'general' },
    contentHash: { type: String, default: undefined },
    altText: { type: String, default: '' },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

// Prevent concurrent duplicate uploads of the exact same content within the same user + folder
MediaSchema.index(
  { contentHash: 1, uploadedBy: 1, folder: 1 },
  {
    unique: true,
    partialFilterExpression: { contentHash: { $type: 'string' } },
  }
);

// Prevent re-compilation error in development
if (process.env.NODE_ENV === 'development') {
    delete mongoose.models.Media;
}

const Media: Model<IMedia> = mongoose.models.Media || mongoose.model<IMedia>('Media', MediaSchema);

export default Media;
