import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Titlebar } from '@core/features/workbench/contributions/browser/Titlebar';

type Slot = 'details' | 'actions';

type TitlebarTargets = {
  details: HTMLDivElement | null;
  actions: HTMLDivElement | null;
  setDetails: (element: HTMLDivElement | null) => void;
  setActions: (element: HTMLDivElement | null) => void;
};

const TitlebarTargetsContext = createContext<TitlebarTargets | null>(null);

export function WorkbenchRequirementTitlebarProvider({ children }: { children: ReactNode }) {
  const [details, setDetails] = useState<HTMLDivElement | null>(null);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const targets = useMemo(() => ({ details, actions, setDetails, setActions }), [details, actions]);

  return (
    <TitlebarTargetsContext.Provider value={targets}>{children}</TitlebarTargetsContext.Provider>
  );
}

export function WorkbenchRequirementTitlebar() {
  const targets = useContext(TitlebarTargetsContext);

  return (
    <Titlebar
      borderless
      leftSlot={
        <div className="flex min-w-0 items-center gap-1 px-2">
          <span className="shrink-0 text-sm font-medium">需求</span>
          <div ref={targets?.setDetails} className="flex min-w-0 items-center gap-1" />
        </div>
      }
      rightSlot={
        <div
          ref={targets?.setActions}
          role="group"
          aria-label="需求操作"
          className="flex items-center gap-1 empty:hidden"
        />
      }
    />
  );
}

export function WorkbenchRequirementTitlebarContent({
  kind,
  children,
}: {
  kind: Slot;
  children: ReactNode;
}) {
  // The workflow stays in the main slot; portal its controls without duplicating its request state.
  const target = useContext(TitlebarTargetsContext)?.[kind];
  return target ? createPortal(children, target) : null;
}
