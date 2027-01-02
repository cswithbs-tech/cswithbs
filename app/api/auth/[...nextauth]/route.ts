import NextAuth, { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import GitHubProvider from "next-auth/providers/github";
import bcrypt from "bcryptjs";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import Setting from "@/models/Setting";
import Notification from "@/models/Notification";
import { getClientIp } from "@/lib/security";
import { checkSharedRateLimit } from "@/lib/rate-limit";

interface DbUserClaims {
  _id: { toString(): string };
  name?: string;
  email?: string;
  image?: string;
  roles?: string[];
  isPremium?: boolean;
  premiumExpiryDate?: Date | string | null;
  isCourseRestricted?: boolean;
  university?: string;
  semester?: string;
  year?: string;
  degree?: string;
}

function applyDbUserToToken(token: Record<string, unknown>, dbUser: DbUserClaims) {
  token.id = dbUser._id.toString();
  token.name = dbUser.name || "";
  token.email = dbUser.email || token.email;
  token.image = dbUser.image || "";
  token.picture = dbUser.image || "";
  token.roles = Array.isArray(dbUser.roles) && dbUser.roles.length > 0 ? dbUser.roles : ["USER"];
  token.isPremium = Boolean(dbUser.isPremium);
  token.premiumExpiryDate = dbUser.premiumExpiryDate
    ? new Date(dbUser.premiumExpiryDate).toISOString()
    : null;
  token.isCourseRestricted = Boolean(dbUser.isCourseRestricted);
  token.university = dbUser.university;
  token.semester = dbUser.semester;
  token.year = dbUser.year;
  token.degree = dbUser.degree;
  token.invalidated = false;
  token.lastSyncedAt = Date.now();
}

const DB_USER_PROJECTION =
  "name email image roles isPremium premiumExpiryDate isCourseRestricted university semester year degree";

export const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID || "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
    }),
    GitHubProvider({
      clientId: process.env.GITHUB_CLIENT_ID || "",
      clientSecret: process.env.GITHUB_CLIENT_SECRET || "",
    }),
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "text" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, req) {
        const email =
          typeof credentials?.email === "string"
            ? credentials.email.trim().toLowerCase()
            : "";
        const password =
          typeof credentials?.password === "string" ? credentials.password : "";

        if (!email || !password) {
          throw new Error("Invalid email or password");
        }

        // Combined IP + email throttling prevents easy DoS lockout of arbitrary emails
        const rawHeaders = (req as { headers?: Record<string, string | string[] | undefined> } | undefined)?.headers;
        const syntheticReq = new Request("http://localhost", {
          headers: rawHeaders
            ? Object.entries(rawHeaders).reduce<Record<string, string>>((acc, [k, v]) => {
                if (typeof v === "string") acc[k] = v;
                else if (Array.isArray(v) && v[0]) acc[k] = v[0];
                return acc;
              }, {})
            : {},
        });
        const ip = getClientIp(syntheticReq);

        const [ipRl, pairRl] = await Promise.all([
          checkSharedRateLimit(`login-ip:${ip}`, 30, 15 * 60 * 1000),
          checkSharedRateLimit(`login:${ip}:${email}`, 10, 15 * 60 * 1000),
        ]);
        if (!ipRl.allowed || !pairRl.allowed) {
          throw new Error("Too many login attempts. Please try again later.");
        }

        await dbConnect();

        const user = await User.findOne({ email });
        if (!user) {
          throw new Error("Invalid email or password");
        }

        if (!user.password) {
          throw new Error("Please sign in with your social account");
        }

        const isValid = await bcrypt.compare(password, user.password);
        if (!isValid) {
          throw new Error("Invalid email or password");
        }

        return {
          id: user._id.toString(),
          name: user.name,
          email: user.email,
          image: user.image,
          roles: user.roles,
          isPremium: Boolean(user.isPremium),
          premiumExpiryDate: user.premiumExpiryDate
            ? new Date(user.premiumExpiryDate).toISOString()
            : null,
          isCourseRestricted: Boolean(user.isCourseRestricted),
          university: user.university,
          semester: user.semester,
          year: user.year,
          degree: user.degree,
        };
      },
    }),
  ],
  pages: {
    signIn: "/login",
    error: "/login",
  },
  callbacks: {
    async signIn({ user, account, profile }) {
      if (account?.provider === "google" || account?.provider === "github") {
        const normalizedEmail =
          typeof user?.email === "string" ? user.email.trim().toLowerCase() : "";
        if (!normalizedEmail) {
          return "/login?error=OAuthEmailMissing";
        }

        // Require verified email evidence on OAuth providers before creating or linking accounts
        if (account.provider === "google") {
          const emailVerified = (profile as { email_verified?: unknown } | undefined)?.email_verified;
          if (emailVerified !== true) {
            return "/login?error=UnverifiedEmail";
          }
        }

        if (account.provider === "github") {
          if (!account.access_token) {
            return "/login?error=UnverifiedEmail";
          }
          try {
            const emailRes = await fetch("https://api.github.com/user/emails", {
              headers: {
                Authorization: `Bearer ${account.access_token}`,
                Accept: "application/vnd.github+json",
                "User-Agent": "cswithbs",
              },
              cache: "no-store",
            });
            if (!emailRes.ok) {
              return "/login?error=UnverifiedEmail";
            }
            const emails = (await emailRes.json()) as Array<{
              email?: string;
              verified?: boolean;
              primary?: boolean;
            }>;
            const isVerified =
              Array.isArray(emails) &&
              emails.some(
                (entry) =>
                  typeof entry.email === "string" &&
                  entry.email.trim().toLowerCase() === normalizedEmail &&
                  entry.verified === true,
              );
            if (!isVerified) {
              return "/login?error=UnverifiedEmail";
            }
          } catch (verifyError) {
            console.error("Failed to verify GitHub email:", verifyError);
            return "/login?error=UnverifiedEmail";
          }
        }

        try {
          await dbConnect();
          const existingUser = (await User.findOne({ email: normalizedEmail })
            .select("_id password emailVerified")
            .lean()) as {
            _id: unknown;
            password?: string;
            emailVerified?: boolean | null;
          } | null;

          if (!existingUser) {
            const regSetting = await Setting.findOne({ key: "registration_enabled" }).lean();
            const registrationOpen = regSetting ? Boolean(regSetting.value) : true;
            if (!registrationOpen) {
              return "/login?error=RegistrationClosed";
            }

            const safeName =
              typeof user.name === "string" && user.name.trim()
                ? user.name.trim().slice(0, 100)
                : normalizedEmail.split("@")[0];

            const newUser = await User.create({
              name: safeName,
              email: normalizedEmail,
              image: typeof user.image === "string" ? user.image : "",
              roles: ["USER"],
              emailVerified: true,
              newsletterSignupSource: account.provider,
              newsletterOnboardingVersion: 1,
            });

            try {
              const firstName = safeName.split(" ")[0] || "there";
              await Notification.create({
                type: "PERSONAL",
                recipient: newUser._id,
                title: "Welcome to CSwithBS! 🎉",
                message: `Hi ${firstName}! We're thrilled to have you here. Explore our notes, subjects, and feel free to customize your profile.`,
                link: `/profile/${newUser._id}`,
              });
            } catch (notifError) {
              console.error("Failed to send social welcome notification:", notifError);
            }
          } else if (existingUser.emailVerified === false) {
            // Pre-account takeover mitigation: revoke any unverified pre-planted password
            await User.updateOne(
              { _id: existingUser._id, emailVerified: false },
              {
                $unset: { password: 1 },
                $set: { emailVerified: true },
              },
            );
          } else if (
            existingUser.emailVerified == null &&
            !existingUser.password
          ) {
            // Backfill legacy OAuth-only account as verified
            await User.updateOne(
              {
                _id: existingUser._id,
                emailVerified: null,
                $or: [
                  { password: { $exists: false } },
                  { password: null },
                  { password: "" },
                ],
              },
              { $set: { emailVerified: true } },
            );
          }

          // Normalize email on user object so jwt() lookup always hits the exact DB record
          user.email = normalizedEmail;
          return true;
        } catch (error) {
          console.error("Error creating user from social login:", error);
          return false;
        }
      }
      return true;
    },

    async jwt({ token, user, account, trigger, session }) {
      const mutableToken = token as Record<string, unknown>;

      // Initial sign-in: ALWAYS resolve MongoDB identity for OAuth providers (never keep provider numeric ID)
      if (user) {
        const normalizedEmail =
          typeof user.email === "string" ? user.email.trim().toLowerCase() : "";

        if (
          account &&
          (account.provider === "google" || account.provider === "github") &&
          normalizedEmail
        ) {
          await dbConnect();
          const dbUser = (await User.findOne({ email: normalizedEmail })
            .select(DB_USER_PROJECTION)
            .lean()) as DbUserClaims | null;
          if (dbUser) {
            applyDbUserToToken(mutableToken, dbUser);
            return mutableToken as typeof token;
          }
          mutableToken.invalidated = true;
          delete mutableToken.id;
          mutableToken.roles = [];
          mutableToken.isPremium = false;
          return mutableToken as typeof token;
        }

        // Credentials sign-in (user object already comes from MongoDB authorize())
        const credUser = user as unknown as {
          id?: string;
          name?: string;
          email?: string;
          image?: string;
          roles?: string[];
          isPremium?: boolean;
          premiumExpiryDate?: string | null;
          isCourseRestricted?: boolean;
          university?: string;
          semester?: string;
          year?: string;
          degree?: string;
        };
        mutableToken.id = credUser.id;
        mutableToken.name = credUser.name;
        mutableToken.email = normalizedEmail || credUser.email;
        mutableToken.image = credUser.image || "";
        mutableToken.picture = credUser.image || "";
        mutableToken.roles =
          Array.isArray(credUser.roles) && credUser.roles.length > 0
            ? credUser.roles
            : ["USER"];
        mutableToken.isPremium = Boolean(credUser.isPremium);
        mutableToken.premiumExpiryDate = credUser.premiumExpiryDate ?? null;
        mutableToken.isCourseRestricted = Boolean(credUser.isCourseRestricted);
        mutableToken.university = credUser.university;
        mutableToken.semester = credUser.semester;
        mutableToken.year = credUser.year;
        mutableToken.degree = credUser.degree;
        mutableToken.invalidated = false;
        mutableToken.lastSyncedAt = Date.now();
        return mutableToken as typeof token;
      }

      if (trigger === "update" && session) {
        const s = session as { name?: string; image?: string };
        if (typeof s.name === "string" && s.name.trim()) {
          mutableToken.name = s.name.trim();
        }
        if (s.image !== undefined) {
          mutableToken.image = s.image;
          mutableToken.picture = s.image;
        }
      }

      // Sync with DB on explicit update() or after 5-minute TTL
      const SYNC_TTL_MS = 5 * 60 * 1000;
      const needsSync =
        trigger === "update" ||
        !mutableToken.id ||
        !mutableToken.lastSyncedAt ||
        Date.now() - Number(mutableToken.lastSyncedAt) > SYNC_TTL_MS;

      const tokenEmail =
        typeof mutableToken.email === "string"
          ? mutableToken.email.trim().toLowerCase()
          : "";

      if (tokenEmail && needsSync) {
        await dbConnect();
        const dbUser = (await User.findOne({ email: tokenEmail })
          .select(DB_USER_PROJECTION)
          .lean()) as DbUserClaims | null;
        if (dbUser) {
          applyDbUserToToken(mutableToken, dbUser);
        } else {
          // Safe NextAuth v4 invalidation flag (avoids non-standard `return null`)
          mutableToken.invalidated = true;
          delete mutableToken.id;
          mutableToken.roles = [];
          mutableToken.isPremium = false;
          mutableToken.premiumExpiryDate = null;
          mutableToken.isCourseRestricted = true;
        }
      }

      return mutableToken as typeof token;
    },

    async session({ session, token }) {
      const t = token as Record<string, unknown>;
      if (t.invalidated || !t.id) {
        return {
          ...session,
          user: undefined,
          error: "SessionInvalidated",
        } as unknown as typeof session;
      }

      if (session?.user) {
        const u = session.user as Record<string, unknown>;
        if (typeof t.name === "string" && t.name) u.name = t.name;
        u.image =
          (typeof t.image === "string" && t.image) ||
          (typeof t.picture === "string" && t.picture) ||
          (typeof u.image === "string" ? u.image : "");
        u.id = t.id;
        u.roles = Array.isArray(t.roles) ? t.roles : ["USER"];
        u.isPremium = Boolean(t.isPremium);
        u.premiumExpiryDate = t.premiumExpiryDate ?? null;
        u.isCourseRestricted = Boolean(t.isCourseRestricted);
        u.university = t.university;
        u.semester = t.semester;
        u.year = t.year;
        u.degree = t.degree;
      }
      return session;
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
};

const handler = NextAuth(authOptions);

export { handler as GET, handler as POST };
