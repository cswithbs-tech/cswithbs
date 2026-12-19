"use client";

import NextTopLoader from "nextjs-toploader";

export default function ProgressBarProvider() {
  return (
    <NextTopLoader
      height={3}
      color="var(--accent)"
      showSpinner={false}
      shadow="0 0 10px var(--accent),0 0 5px var(--accent)"
    />
  );
}
