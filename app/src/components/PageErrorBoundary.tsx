import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  /** Bumped by «Riprova»: the page is mounted again from scratch. */
  attempt: number;
}

/**
 * Keeps an unexpected error inside one page (A0): without it React unmounts the whole application and the window
 * is left empty, top bar included. The workspace gives it a `key` per match and page, so changing either starts
 * clean.
 */
export class PageErrorBoundary extends Component<Props, State> {
  state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Errore nella pagina", error, info.componentStack);
  }

  retry = () => this.setState((s) => ({ error: null, attempt: s.attempt + 1 }));

  render() {
    const { error, attempt } = this.state;
    if (!error) return <PageAttempt key={attempt}>{this.props.children}</PageAttempt>;
    return (
      <div className="ws-center page-error" role="alert">
        <h2 className="page-error-title">Questa pagina ha avuto un problema</h2>
        <p className="page-error-hint">Puoi riprovare o passare a un'altra pagina dalla barra in alto.</p>
        <button className="btn" onClick={this.retry}>
          Riprova
        </button>
        <code className="page-error-detail">{error.message || error.name}</code>
      </div>
    );
  }
}

/** A keyed wrapper, so «Riprova» remounts the page instead of reusing its broken state. */
function PageAttempt({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
