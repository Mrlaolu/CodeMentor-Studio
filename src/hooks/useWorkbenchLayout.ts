import { useEffect, useRef, useState } from 'react';
import { compilerMinHeight, panelLayout, type PanelName } from '../../shared/panels';
import type { Settings } from '../../shared/types';

export function useWorkbenchLayout(settings: Settings, showStudy: boolean) {
  const layoutRef = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(window.innerWidth);
  const [layoutHeight, setLayoutHeight] = useState(window.innerHeight);
  const [panelPreview, setPanelPreview] = useState<{ panel: PanelName; width: number }>();
  const [compilerPreviewHeight, setCompilerPreviewHeight] = useState<number>();

  useEffect(() => {
    const element = layoutRef.current;
    if (!element) return;
    const measure = () => {
      setLayoutWidth(element.clientWidth);
      setLayoutHeight(element.clientHeight);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  const compilerMaxHeight = Math.max(compilerMinHeight, Math.floor(layoutHeight - 120));
  const defaultCompilerHeight = Math.max(148, Math.min(244, Math.round(layoutHeight * 0.26)));
  const compilerHeight = Math.min(
    compilerMaxHeight,
    compilerPreviewHeight ?? (settings.compilerHeight || defaultCompilerHeight),
  );

  const panels = panelLayout(
    layoutWidth,
    showStudy,
    panelPreview?.panel === 'explorerWidth' ? panelPreview.width : settings.explorerWidth,
    panelPreview?.panel === 'studyWidth' ? panelPreview.width : settings.studyWidth,
  );

  const resizeClass = panelPreview
    ? ' resizing-panels'
    : compilerPreviewHeight !== undefined
      ? ' resizing-panels-horizontal'
      : '';

  return {
    layoutRef,
    panels,
    compilerHeight,
    compilerMaxHeight,
    setPanelPreview,
    setCompilerPreviewHeight,
    resizeClass,
  };
}
