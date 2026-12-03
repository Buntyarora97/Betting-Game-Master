import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth";

type QueryErrorProps = {
  error?: unknown;
  title?: string;
  onRetry: () => void;
  retrying?: boolean;
};

export function QueryError({
  error,
  title = "This section could not be loaded",
  onRetry,
  retrying = false,
}: QueryErrorProps) {
  const { logout } = useAuth();
  const isUnauthorized =
    !!error &&
    typeof error === "object" &&
    "status" in error &&
    (error as { status?: unknown }).status === 401;
  const message =
    isUnauthorized
      ? "Sign in again to continue."
      : error instanceof Error && error.message
        ? error.message
        : "Check the connection and try again.";

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-destructive/40 bg-destructive/5 p-4"
    >
      <div className="min-w-0">
        <p className="font-medium text-destructive">{isUnauthorized ? "Admin login expired" : title}</p>
        <p className="mt-1 break-words text-sm text-muted-foreground">{message}</p>
      </div>
      <Button
        type="button"
        variant="outline"
        onClick={isUnauthorized ? logout : onRetry}
        disabled={retrying && !isUnauthorized}
      >
        {isUnauthorized ? "Sign in again" : retrying ? "Retrying…" : "Try again"}
      </Button>
    </div>
  );
}
