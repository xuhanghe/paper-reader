"use client";

import { useEffect, useState } from "react";
import { startUiSync } from "@/lib/ui-sync";

// The app reads how it was left — tabs, the open paper, panels — out of the
// browser's storage as it mounts. The host keeps the copy every device
// shares (lib/ui-sync), so the app is held back for the one exchange that
// brings this browser level with it, and mounts on what it would have found
// on any other device. Until then the page is the plain backdrop it has
// always shown before its state was known.
export function UiSync({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let mounted = true;
    void startUiSync().then(() => { if (mounted) setReady(true); });
    return () => { mounted = false; };
  }, []);
  if (!ready) return <div className="h-screen" style={{ background: "var(--paper)" }} />;
  return <>{children}</>;
}
