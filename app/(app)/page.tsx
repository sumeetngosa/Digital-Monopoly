import { redirect } from "next/navigation";

/**
 * Phase 0 has one screen behind the guard. The game list of §6.2 replaces this
 * redirect in Phase 2.
 */
export default function HomePage() {
  redirect("/health");
}
