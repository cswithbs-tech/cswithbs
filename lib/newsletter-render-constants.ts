export const EMAIL_LOGO_URL =
  process.env.EMAIL_LOGO_URL ||
  "https://res.cloudinary.com/cswithbs/image/upload/v1791785820/cswithbs_logo_email.png";

export function getSiteUrlFromEnv(): string {
  return (
    process.env.EMAIL_SITE_URL ||
    process.env.NEXTAUTH_URL ||
    "https://www.cswithbs.com"
  ).replace(/\/+$/, "");
}
