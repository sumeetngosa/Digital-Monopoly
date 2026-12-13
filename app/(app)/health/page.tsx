import { APP_NAME } from "@/lib/app-config";

/**
 * The deploy check: if a preview loads this page, the build, the environment
 * and the sign-in guard all work. It reads the app's name from APP_NAME.
 */
export default function HealthPage() {
  return (
    <section className="mx-auto flex w-full max-w-md flex-col gap-4">
      <div className="rounded-unit border border-unit-edge bg-lcd-bg p-6">
        <h1 className="font-mono text-2xl text-lcd-digit">{APP_NAME}</h1>
      </div>
      <p className="text-sm text-text-dim">Deployed and running.</p>
    </section>
  );
}
