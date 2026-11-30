"use client";

import dynamic from "next/dynamic";
import { Component, useState, type ComponentType, type ReactNode } from "react";
import { Button } from "@astryxdesign/core/Button";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { Modal } from "./modal";

type BoundaryProps = {
  children: ReactNode;
  fallback: (retry: () => void) => ReactNode;
  onFail: () => void;
  onRetry: () => void;
};

class PanelBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFail();
  }
  retry = () => {
    this.props.onRetry();
    this.setState({ failed: false });
  };
  render() {
    return this.state.failed ? this.props.fallback(this.retry) : this.props.children;
  }
}

/**
 * Keeps a failed panel from replacing the whole page with the error page, for example when its code cannot be
 * downloaded (offline, or removed by a newer deploy). `initial` is a module-level dynamic() so Next.js can preload it.
 * A lazy component remembers a failed download, so each failure prepares a new one for the next try.
 */
export function recoverable<P extends object>(
  initial: ComponentType<P>,
  load: () => Promise<ComponentType<P>>,
  fallback: (props: P, retry: () => void) => ReactNode,
): ComponentType<P> {
  let latest = initial;
  const renew = () => {
    latest = dynamic<P>(load, {
      loading: () => (
        <Text type="supporting" role="status">
          불러오는 중…
        </Text>
      ),
    });
  };
  return function RecoverablePanel(props: P) {
    const [Panel, setPanel] = useState<ComponentType<P>>(() => latest);
    return (
      <PanelBoundary onFail={renew} onRetry={() => setPanel(() => latest)} fallback={retry => fallback(props, retry)}>
        <Panel {...props} />
      </PanelBoundary>
    );
  };
}

/** Shown in place of a panel on the page. Reloading keeps the address, so it comes back to the same view. */
export function PanelFailed({ retry }: { retry: () => void }): React.ReactElement {
  return (
    <VStack gap={2} role="alert">
      <Text type="supporting">이 화면을 불러오지 못했어요. 연결을 확인하고 다시 시도하거나 새로고침해 주세요.</Text>
      <HStack gap={2} wrap="wrap">
        <Button variant="secondary" size="sm" label="다시 시도" onClick={retry} />
        <Button variant="ghost" size="sm" label="새로고침" onClick={() => window.location.reload()} />
      </HStack>
    </VStack>
  );
}

/** The same notice for a panel that opens as a dialog. */
export function DialogFailed({ retry, close }: { retry: () => void; close: () => void }): React.ReactElement {
  return (
    <Modal close={close} label="화면을 불러오지 못했어요">
      <VStack gap={3}>
        <PanelFailed retry={retry} />
        <HStack>
          <Button variant="ghost" size="sm" label="닫기" onClick={close} />
        </HStack>
      </VStack>
    </Modal>
  );
}
