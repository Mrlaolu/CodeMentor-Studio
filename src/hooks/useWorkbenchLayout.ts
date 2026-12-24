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
      const w = Math.min(element.clientWidth || window.innerWidth, window.innerWidth);
      const h = Math.min(element.clientHeight || window.innerHeight, window.innerHeight);
      setLayoutWidth(w);
      setLayoutHeight(h);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    measure();
    const raf = requestAnimationFrame(measure);
    const timer = window.setTimeout(measure, 80);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [settings.uiZoom, settings.uiFontSize]);

  const compilerMaxHeight = Math.max(compilerMinHeight, Math.floor(layoutHeight - 120));
  const defaultCompilerHeight = Math.max(176, Math.min(244, Math.round(layoutHeight * 0.30)));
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
