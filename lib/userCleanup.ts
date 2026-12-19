import Comment from "@/models/Comment";
import Notification from "@/models/Notification";

/**
 * Deletes user-owned personal records (comments and personal notifications) when an account is removed.
 */
export async function cleanupDeletedUserData(userId: string): Promise<void> {
  await Promise.all([
    Comment.deleteMany({ author: userId }),
    Notification.deleteMany({ recipient: userId }),
  ]);
}
