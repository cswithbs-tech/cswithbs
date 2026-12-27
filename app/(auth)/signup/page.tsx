import { getSiteSettings } from "@/lib/settings";
import { SignupForm } from "./SignupForm";

export const revalidate = 3600;

export default async function SignupPage() {
  const settings =
    process.env.SKIP_DB_STATIC_PARAMS === "true"
      ? {}
      : await getSiteSettings();
  const rawReg = settings.registration_enabled;
  const registrationEnabled =
    rawReg === false || rawReg === "false" ? false : true;

  return <SignupForm registrationEnabled={registrationEnabled} />;
}
