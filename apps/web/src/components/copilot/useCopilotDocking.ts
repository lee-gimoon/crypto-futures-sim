import {
  useCallback,
  useEffect,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  COPILOT_MAX_WIDTH,
  COPILOT_MIN_WIDTH,
  useCopilotStore,
} from '../../stores/copilot-store';

const DESKTOP_MEDIA_QUERY = '(min-width: 1024px)';
const KEYBOARD_RESIZE_STEP = 20;

function readIsDesktopViewport(): boolean {
  if (typeof window === 'undefined') return true;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(DESKTOP_MEDIA_QUERY).matches;
  }
  return window.innerWidth >= 1024;
}

export interface CopilotDockingState {
  isDesktop: boolean;
  panelWidth: number;
  isResizing: boolean;
  minWidth: number;
  maxWidth: number;
  handleResizePointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  handleResizeKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  handleResizeDoubleClick: () => void;
}

export function useCopilotDocking(): CopilotDockingState {
  const panelWidth = useCopilotStore((s) => s.panelWidth);
  const setPanelWidth = useCopilotStore((s) => s.setPanelWidth);
  const resetPanelWidth = useCopilotStore((s) => s.resetPanelWidth);

  const [isDesktop, setIsDesktop] = useState<boolean>(readIsDesktopViewport);
  const [isResizing, setIsResizing] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const media = window.matchMedia(DESKTOP_MEDIA_QUERY);
    const update = () => setIsDesktop(media.matches);
    update();
    media.addEventListener('change', update);
    return () => {
      media.removeEventListener('change', update);
    };
  }, []);

  const handleResizePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!isDesktop) return;
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = useCopilotStore.getState().panelWidth;
      setIsResizing(true);

      const previousUserSelect = document.body.style.userSelect;
      const previousCursor = document.body.style.cursor;
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';

      const onPointerMove = (moveEvent: PointerEvent) => {
        const deltaX = startX - moveEvent.clientX;
        setPanelWidth(startWidth + deltaX);
      };

      const cleanup = () => {
        setIsResizing(false);
        document.body.style.userSelect = previousUserSelect;
        document.body.style.cursor = previousCursor;
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
      };

      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [isDesktop, setPanelWidth],
  );

  const handleResizeKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setPanelWidth(panelWidth + KEYBOARD_RESIZE_STEP);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setPanelWidth(panelWidth - KEYBOARD_RESIZE_STEP);
      } else if (e.key === 'Home') {
        e.preventDefault();
        resetPanelWidth();
      }
    },
    [panelWidth, setPanelWidth, resetPanelWidth],
  );

  const handleResizeDoubleClick = useCallback(() => {
    resetPanelWidth();
  }, [resetPanelWidth]);

  return {
    isDesktop,
    panelWidth,
    isResizing,
    minWidth: COPILOT_MIN_WIDTH,
    maxWidth: COPILOT_MAX_WIDTH,
    handleResizePointerDown,
    handleResizeKeyDown,
    handleResizeDoubleClick,
  };
}
