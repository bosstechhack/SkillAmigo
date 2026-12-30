import "next-auth";

// Fields that the session callback in app/lib/auth.js adds to session.user
declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      name?: string | null;
      email?: string | null;
      image?: string | null;
      phone?: string | null;
      profile_picture?: string | null;
      bio?: string | null;
      role: "user" | "seller" | "admin";
      is_verified: boolean;
      merit_credits: number;
      // DECIMAL columns arrive from pg as strings
      balance: number | string;
    };
  }
}
