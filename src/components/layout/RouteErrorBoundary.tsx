import { Component, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/ErrorState";
import { ROUTE_PATHS } from "@/config/routes";

interface RouteErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string;
}

interface RouteErrorBoundaryState {
  hasError: boolean;
  isOfflineOrChunkFailure: boolean;
}

function isChunkOrNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const msg = `${error.name} ${error.message}`.toLowerCase();
  return (
    msg.includes("chunk") ||
    msg.includes("dynamically imported module") ||
    msg.includes("failed to fetch") ||
    msg.includes("load failed") ||
    msg.includes("network")
  );
}

function ErrorFallbackView({
  isOfflineOrChunkFailure,
  onReset,
}: {
  isOfflineOrChunkFailure: boolean;
  onReset: () => void;
}) {
  const { t } = useTranslation("common");

  return (
    <PageContainer variant="reading">
      <ErrorState
        title={
          isOfflineOrChunkFailure ? t("routeError.offlineTitle") : t("routeError.unexpectedTitle")
        }
        description={
          isOfflineOrChunkFailure
            ? t("routeError.offlineDescription")
            : t("routeError.unexpectedDescription")
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="primary" size="sm" onClick={onReset}>
              {t("common.retry")}
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to={ROUTE_PATHS.home} onClick={onReset}>
                {t("unavailable.returnHome")}
              </Link>
            </Button>
          </div>
        }
      />
    </PageContainer>
  );
}

/**
 * Prevents blank crashes across lazy route transitions (such as offline uncached chunk loads)
 * and unexpected render errors while keeping accessible bilingual recovery navigation intact.
 */
export class RouteErrorBoundary extends Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  override state: RouteErrorBoundaryState = {
    hasError: false,
    isOfflineOrChunkFailure: false,
  };

  static getDerivedStateFromError(error: unknown): RouteErrorBoundaryState {
    return {
      hasError: true,
      isOfflineOrChunkFailure:
        isChunkOrNetworkError(error) ||
        (typeof navigator !== "undefined" && navigator.onLine === false),
    };
  }

  override componentDidUpdate(prevProps: RouteErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, isOfflineOrChunkFailure: false });
    }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error fallback UI handles user recovery without dumping raw stack traces into UI.
  }

  private handleReset = () => {
    this.setState({ hasError: false, isOfflineOrChunkFailure: false });
  };

  override render() {
    if (this.state.hasError) {
      return (
        <ErrorFallbackView
          isOfflineOrChunkFailure={this.state.isOfflineOrChunkFailure}
          onReset={this.handleReset}
        />
      );
    }
    return this.props.children;
  }
}
