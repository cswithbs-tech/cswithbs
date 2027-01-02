import mongoose, { Schema } from 'mongoose';

const UserSchema = new Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String }, // Optional because of OAuth
    emailVerified: { type: Boolean }, // No default: undefined = legacy, false = unverified password signup, true = verified
    image: { type: String, default: "" },
    roles: { 
      type: [String], 
      enum: ['USER', 'PREMIUM', 'WRITER', 'ADMIN', 'SUPER_ADMIN'], 
      default: ['USER'] 
    },
    isPremium: { type: Boolean, default: false },
    premiumExpiryDate: { type: Date, default: null },
    bio: { type: String, default: '' },
    articleSignature: { type: String, default: '' },
    title: { type: String, default: '' }, // e.g. "Senior Editor"
    qualification: { type: String, default: '' }, // e.g. "PhD in Astrophysics"
    occupation: { type: String, default: 'Student' }, // e.g. "Freelance Science Writer"
    degree: { type: String, default: '' }, // e.g. "MCA (Master of Computer Applications)"
    university: { type: String, default: '' },
    semester: { type: String, default: '' },
    year: { type: String, default: '' },
    location: { type: String, default: '' }, // e.g. "New York, USA"
    bannerImage: { type: String, default: '' },
    isCourseRestricted: { type: Boolean, default: false }, // Used to block users from courses if identity verification fails
    socialLinks: {
        twitter: { type: String, default: '' },
        linkedin: { type: String, default: '' },
        github: { type: String, default: '' },
        facebook: { type: String, default: '' },
        website: { type: String, default: '' }
    },
    readNotifications: [{ type: Schema.Types.ObjectId, ref: 'Notification' }],
    hiddenNotifications: [{ type: Schema.Types.ObjectId, ref: 'Notification' }],
    bookmarks: [{ type: Schema.Types.ObjectId, ref: 'Post' }],
    bookmarkedNotes: [{ type: Schema.Types.ObjectId, ref: 'Note' }],
    likedPosts: [{ type: Schema.Types.ObjectId, ref: 'Post' }],
    // Server-owned newsletter onboarding & prompt state (NEVER delivery authority; Subscriber is authoritative)
    newsletterSignupSource: {
      type: String,
      enum: ['', 'legacy', 'credentials', 'google', 'github'],
      default: '',
    },
    newsletterOnboardingVersion: { type: Number, default: 0 },
    newsletterPromptPresentedAt: { type: Date, default: null },
    newsletterPromptDismissedAt: { type: Date, default: null },
    newsletterPromptDecision: {
      type: String,
      enum: ['', 'presented', 'dismissed', 'subscribed', 'confirmation_requested', 'no_thanks'],
      default: '',
    },
  },
  { timestamps: true }
);

// Only reset model cache in dev so hot-reloading picks up schema changes
if (process.env.NODE_ENV !== 'production' && mongoose.models?.User) {
  delete mongoose.models.User;
}

export const User = mongoose.models.User || mongoose.model('User', UserSchema);
export default User;
