export const panelMin = { explorerWidth: 130, studyWidth: 230 } as const;
export type PanelName = keyof typeof panelMin;
export const panelMax = 4096;
export const compilerMinHeight = 132;

export function panelLayout(
  width: number,
  showStudy: boolean,
  requestedLeft?: number,
  requestedRight?: number,
) {
  const editorMin = Math.max(180, Math.min(320, Math.round(width * 0.29)));
  const dividerTotal = showStudy ? 10 : 5;
  const minRight = showStudy ? panelMin.studyWidth : 0;
  const budget = Math.max(panelMin.explorerWidth + minRight, width - 44 - dividerTotal - editorMin);

  const autoLeft = width <= 760 ? 137 : Math.round(Math.max(174, Math.min(264, width * 0.17)));
  const autoRight = Math.round(Math.max(280, Math.min(490, width * 0.30)));

  const explorerWidth = Math.min(requestedLeft || autoLeft, budget - minRight);
  const studyWidth = showStudy ? Math.min(requestedRight || autoRight, budget - explorerWidth) : 0;

  return {
    explorerWidth,
    studyWidth,
    leftLimit: Math.min(panelMax, budget - studyWidth),
    rightLimit: Math.min(panelMax, budget - explorerWidth),
  };
}
