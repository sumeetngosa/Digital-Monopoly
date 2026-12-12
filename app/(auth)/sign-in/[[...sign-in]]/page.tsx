import { SignIn } from "@clerk/nextjs";
import { APP_NAME } from "@/lib/app-config";

/**
 * The only signed-out route (§6.1). Everything else redirects here.
 */
export default function SignInPage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-unit-body px-4 py-10">
      <h1 className="font-mono text-lg tracking-[0.2em] text-lcd-digit uppercase">
        {APP_NAME}
      </h1>
      <div className="w-full max-w-sm rounded-unit border border-unit-edge bg-unit-panel p-6">
        <SignIn />
      </div>
    </main>
  );
}
