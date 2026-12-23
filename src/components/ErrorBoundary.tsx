import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    message: '',
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Ein unerwarteter Fehler ist aufgetreten.',
    };
  }

  public componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('AbdruckAtelier ErrorBoundary:', error, info.componentStack);
  }

  public render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isPermissionError =
      this.state.message.includes('Missing or insufficient permissions') ||
      this.state.message.includes('permission-denied');

    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F5F0] px-6 py-12 text-[#23221F]">
        <div className="w-full max-w-md rounded-2xl border border-[#E2DDD2] bg-white p-7 text-center shadow-xs">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FDF2EC] text-[#B45309]">
            <AlertTriangle className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-lg font-semibold text-[#23221F]">
            Ansicht konnte nicht geladen werden
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#5F5C55]">
            {isPermissionError
              ? 'Die Cloud-Berechtigung konnte nicht bestätigt werden. Bitte melden Sie sich kurz erneut mit Ihrem Google-Konto an.'
              : 'Es ist ein unerwarteter Fehler aufgetreten. Ihre lokal gespeicherten Fälle bleiben vollständig erhalten.'}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-6 inline-flex items-center gap-2 rounded-xl bg-[#4A6B5D] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#3B574B]"
          >
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            <span>Neu laden</span>
          </button>
        </div>
      </div>
    );
  }
}
