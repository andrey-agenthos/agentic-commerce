'use client';

import { Component, type ErrorInfo, type ReactNode } from 'react';

// BR-F27-40: each section and block renders inside its own error boundary, so one failing
// component leaves only its own node out. A client component: in the Next.js App Router, errors
// thrown by server-rendered children reach the nearest client boundary too.

type Props = { children?: ReactNode; node: string; type: string };
type State = { failed: boolean };

export class NodeBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    if (process.env['NODE_ENV'] !== 'production') {
      console.warn(
        `[layouts] ${this.props.type} ${this.props.node} failed to render and was skipped.`,
        error,
        info.componentStack,
      );
    }
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
