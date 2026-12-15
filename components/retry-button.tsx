"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

/**
 * A retry for a **server component's** read (§8's failure states, P6P-T02).
 *
 * A link back to the same URL can be answered from Next's client cache, so it
 * is not a reliable retry. `router.refresh()` asks the server for the route
 * again, which is what "Try again" has to mean for a screen whose failure was
 * the read itself.
 */
export function RetryButton() {
  const router = useRouter();

  return (
    <Button type="button" variant="outline" onClick={() => router.refresh()}>
      Try again
    </Button>
  );
}
