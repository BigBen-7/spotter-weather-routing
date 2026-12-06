import type { ServiceStatus } from "@/hooks/useServiceStatus";

const STATUS_TEXT: Record<ServiceStatus, string> = {
  checking: "Checking service…",
  waking: "Waking the service, about a minute…",
  ready: "Service ready",
  unconfigured: "Routing is not configured",
  unreachable: "Service unreachable",
};

export function AppHeader({ status, onRecheck }: { status: ServiceStatus; onRecheck: () => void }) {
  return (
    <header className="app-header">
      <div className="flex min-w-0 items-baseline gap-3">
        <h1 className="wordmark">Spotter</h1>
        <p className="hidden truncate text-sm text-on-asphalt-soft sm:block">
          Weather-aware truck routing
        </p>
      </div>
      <div className="flex items-center gap-2 text-xs">
        <span className={`status-dot status-${status}`} aria-hidden="true" />
        <span role="status">{STATUS_TEXT[status]}</span>
        {status === "unreachable" && (
          <button type="button" className="underline underline-offset-2" onClick={onRecheck}>
            Check again
          </button>
        )}
      </div>
    </header>
  );
}
