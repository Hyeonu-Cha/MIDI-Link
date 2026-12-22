import { Component, ErrorInfo, ReactNode } from 'react';

interface Props { children: ReactNode; }
interface State { hasError: boolean; error: Error | null; }

class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('MIDI-Link error:', error, errorInfo);
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <div className="flex items-center justify-center h-screen bg-paper text-ink p-6">
        <div className="text-center max-w-md w-full rounded-panel border border-rule bg-paper-2 p-8 space-y-4">
          <span className="material-symbols-outlined text-4xl text-bad mx-auto" aria-hidden="true">error</span>
          <h2 className="text-lg font-medium tracking-tight text-ink">Something went wrong</h2>
          <p className="text-xs text-muted measured break-words">
            {this.state.error?.message || 'An unexpected error occurred.'}
          </p>
          <div className="flex gap-2 justify-center pt-2">
            <button
              type="button"
              className="h-9 px-4 rounded-control bg-accent text-accent-ink hover:opacity-90 text-sm font-medium whitespace-nowrap transition-opacity"
              onClick={() => this.setState({ hasError: false, error: null })}
            >
              Try again
            </button>
            <button
              type="button"
              className="h-9 px-4 rounded-control bg-paper-3 text-ink-2 border border-rule-2 hover:text-ink hover:border-muted text-sm font-medium whitespace-nowrap transition-colors"
              onClick={() => window.location.reload()}
            >
              Reload app
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
