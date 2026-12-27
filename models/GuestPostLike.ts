import mongoose, { Schema, Document } from "mongoose";

export interface IGuestPostLike extends Document {
  postId: mongoose.Types.ObjectId;
  guestIdHash: string;
  createdAt: Date;
}

const GuestPostLikeSchema = new Schema<IGuestPostLike>(
  {
    postId: {
      type: Schema.Types.ObjectId,
      ref: "Post",
      required: true,
    },
    guestIdHash: {
      type: String,
      required: true,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

GuestPostLikeSchema.index({ postId: 1, guestIdHash: 1 }, { unique: true });

const GuestPostLike =
  mongoose.models.GuestPostLike ||
  mongoose.model<IGuestPostLike>("GuestPostLike", GuestPostLikeSchema);

export default GuestPostLike;
