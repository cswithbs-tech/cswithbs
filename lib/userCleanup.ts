import mongoose from "mongoose";
import Comment from "@/models/Comment";
import Notification from "@/models/Notification";
import Media from "@/models/Media";
import Collaboration from "@/models/Collaboration";

/**
 * CSwithBS account deletion policy:
 * - DELETE: personal comments and personal notifications.
 * - DETACH: `Media.uploadedBy` (assets stay intact so published articles/courses never break)
 *   and `Collaboration.coAuthors` references.
 * - RETAIN: `Post`, `Note`, `Collaboration.student`, and `PaymentRequest` records
 *   for academic integrity and financial/UTR audit history (UIs render "Deleted User" cleanly).
 *
 * Call BEFORE `User.findByIdAndDelete()` so any transient failure leaves the account intact and retryable.
 */
export async function cleanupDeletedUserData(userId: string): Promise<void> {
  const userObjId = mongoose.Types.ObjectId.isValid(userId)
    ? new mongoose.Types.ObjectId(userId)
    : userId;

  await Promise.all([
    Comment.deleteMany({ author: userId }),
    Notification.deleteMany({ recipient: userId }),
    Media.updateMany({ uploadedBy: userId }, { $unset: { uploadedBy: 1 } }),
    Collaboration.updateMany(
      { coAuthors: userObjId },
      { $pull: { coAuthors: userObjId } },
    ),
  ]);
}
