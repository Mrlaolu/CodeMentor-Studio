export const panelMin = { explorerWidth: 130, studyWidth: 230 };
export type PanelName = keyof typeof panelMin;
export const panelMax = 4096;
export const compilerMinHeight = 132;

export function panelLayout(width: number, showStudy: boolean, requestedLeft?: number, requestedRight?: number) {
  const editorMin = Math.max(180, Math.min(320, Math.round(width * .29)));
  const budget = Math.max(panelMin.explorerWidth + (showStudy ? panelMin.studyWidth : 0),
    width - 44 - (showStudy ? 10 : 5) - editorMin);
  const autoLeft = width <= 760 ? 137 : Math.round(Math.max(174, Math.min(264, width * .17)));
  const autoRight = Math.round(Math.max(280, Math.min(490, width * .30)));
  const explorerWidth = Math.min(requestedLeft || autoLeft, budget - (showStudy ? panelMin.studyWidth : 0));
  const studyWidth = showStudy ? Math.min(requestedRight || autoRight, budget - explorerWidth) : 0;
  return { explorerWidth, studyWidth,
    leftLimit: Math.min(panelMax, budget - studyWidth), rightLimit: Math.min(panelMax, budget - explorerWidth) };
}
