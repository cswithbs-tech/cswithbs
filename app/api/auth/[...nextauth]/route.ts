import NextAuth, { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import dbConnect from "@/lib/db";
import User from "@/models/User";
import Setting from "@/models/Setting";
import Notification from "@/models/Notification";
import bcrypt from "bcryptjs";
import { checkRateLimit } from "@/lib/security";

import GoogleProvider from "next-auth/providers/google";
import GitHubProvider from "next-auth/providers/github";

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
                password: { label: "Password", type: "password" }
            },
            async authorize(credentials) {
                const email =
                    typeof credentials?.email === "string"
                        ? credentials.email.trim().toLowerCase()
                        : "";
                const password =
                    typeof credentials?.password === "string"
                        ? credentials.password
                        : "";

                if (!email || !password) {
                    throw new Error("Invalid email or password");
                }

                const rl = checkRateLimit(`login:${email}`, 10, 15 * 60 * 1000);
                if (!rl.allowed) {
                    throw new Error("Too many login attempts. Please try again later.");
                }

                await dbConnect();
                
                // 1. Check Database
                const user = await User.findOne({ email });
                if (!user) {
                    throw new Error("Invalid email or password");
                }

                // If user registered with social, they might not have a password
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
                    isPremium: user.isPremium
                };
            }
        })
    ],
    pages: {
        signIn: "/login",
        error: "/login",
    },
    callbacks: {
        async signIn({ user, account }: any) {
            if (account?.provider === 'google' || account?.provider === 'github') {
                try {
                    await dbConnect();
                    const existingUser = await User.findOne({ email: user.email });
                    
                    if (!existingUser) {
                        // Check if registration is open
                        const regSetting = await Setting.findOne({ key: 'registration_enabled' });
                        const registrationOpen = regSetting ? Boolean(regSetting.value) : true; // Default open
                        if (!registrationOpen) {
                            return '/login?error=RegistrationClosed';
                        }
                        const newUser = await User.create({
                            name: user.name,
                            email: user.email,
                            image: user.image,
                            roles: ['USER'], 
                        });

                        // Send personalized welcome notification
                        try {
                            const firstName = user.name?.split(' ')[0] || 'there';
                            await Notification.create({
                                type: "PERSONAL",
                                recipient: newUser._id,
                                title: "Welcome to CSwithBS! 🎉",
                                message: `Hi ${firstName}! We're thrilled to have you here. Explore our notes, subjects, and feel free to customize your profile.`,
                                link: `/profile/${newUser._id}`
                            });
                        } catch (notifError) {
                            console.error("Failed to send social welcome notification:", notifError);
                        }
                    }
                    return true;
                } catch (error) {
                    console.error("Error creating user from social login:", error);
                    return false;
                }
            }
            return true;
        },
        async jwt({ token, user, trigger, session }: any) {
            // Initial Sign In
            if (user) {
                token.id = user.id;
                token.name = user.name;
                token.email = user.email;
                token.image = user.image;
                token.picture = user.image;
                token.roles = user.roles;
                token.isPremium = (user as any).isPremium;
                token.isCourseRestricted = (user as any).isCourseRestricted;
                token.university = (user as any).university;
                token.semester = (user as any).semester;
                token.year = (user as any).year;
                token.degree = (user as any).degree;
                token.lastSyncedAt = Date.now();
                return token;
            }

            // Client update() called
            if (trigger === "update" && session) {
                if (session.name) token.name = session.name;
                if (session.image !== undefined) {
                    token.image = session.image;
                    token.picture = session.image;
                }
            }

            // Sync with DB only on explicit update() or after 5-minute TTL (avoids querying MongoDB on every session read)
            const SYNC_TTL_MS = 5 * 60 * 1000;
            const needsSync =
                trigger === "update" ||
                !token.lastSyncedAt ||
                Date.now() - Number(token.lastSyncedAt) > SYNC_TTL_MS;

            if (token.email && needsSync) {
                 await dbConnect();
                 const dbUser = await User.findOne({ email: token.email })
                   .select("name image roles isPremium isCourseRestricted university semester year degree")
                   .lean();
                 if (dbUser) {
                     token.name = dbUser.name;
                     token.image = dbUser.image || "";
                     token.picture = dbUser.image || "";
                     token.roles = dbUser.roles;
                     token.isPremium = dbUser.isPremium;
                     token.id = dbUser._id.toString();
                     token.isCourseRestricted = dbUser.isCourseRestricted;
                     token.university = dbUser.university;
                     token.semester = dbUser.semester;
                     token.year = dbUser.year;
                     token.degree = dbUser.degree;
                     token.lastSyncedAt = Date.now();
                 } else {
                     // User was deleted from DB! Destroy the session.
                     return null;
                 }
            }

            return token;
        },
        async session({ session, token }: any) {
             if (session?.user) {
                const legacyRole = token.role ? [typeof token.role === 'string' ? token.role.toUpperCase() : ''] : [];
                if (token.name) session.user.name = token.name;
                session.user.image = token.image || token.picture || session.user.image || "";
                (session.user as any).roles = token.roles || legacyRole;
                (session.user as any).isPremium = token.isPremium || false;
                (session.user as any).id = token.id;
                (session.user as any).isCourseRestricted = token.isCourseRestricted || false;
                (session.user as any).university = token.university;
                (session.user as any).semester = token.semester;
                (session.user as any).year = token.year;
                (session.user as any).degree = token.degree;
            }
            return session;
        }
    },
    secret: process.env.NEXTAUTH_SECRET,
};

const handler = NextAuth(authOptions);

export { handler as GET, handler as POST };
