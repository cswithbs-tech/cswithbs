"use client";

import { useState } from "react";

interface UserAvatarProps {
  src?: string | null;
  name?: string | null;
  alt?: string;
  className?: string;
}

export function UserAvatar({
  src,
  name,
  alt = "",
  className = "w-full h-full object-cover",
}: UserAvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const trimmed = src?.trim() || "";
  const isBroken = !trimmed || failedSrc === trimmed;

  if (isBroken) {
    return <>{(name?.trim()?.charAt(0) || "?").toUpperCase()}</>;
  }

  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src={trimmed}
      alt={alt}
      className={className}
      onError={() => setFailedSrc(trimmed)}
    />
  );
}
