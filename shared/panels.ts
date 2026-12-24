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
  const safeWidth = Math.max(320, Math.floor(width));
  const railWidth = safeWidth <= 760 ? 38 : 44;
  const dividerTotal = showStudy ? 2 : 1;
  const available = Math.max(120, safeWidth - railWidth - dividerTotal);

  const editorMin = Math.min(320, Math.max(180, Math.round(safeWidth * 0.29)));
  const rawBudget = Math.max(0, available - editorMin);
  const desiredMinLeft = panelMin.explorerWidth;
  const desiredMinRight = showStudy ? panelMin.studyWidth : 0;
  const desiredMinTotal = desiredMinLeft + desiredMinRight;

  // Never let side panels exceed available viewport width on narrow or high-zoom screens.
  let minLeft: number = desiredMinLeft;
  let minRight: number = desiredMinRight;
  let budget = rawBudget;
  if (rawBudget < desiredMinTotal) {
    const tightBudget = Math.max(0, available - Math.min(editorMin, 140));
    budget = tightBudget;
    if (tightBudget < desiredMinTotal && desiredMinTotal > 0) {
      const scale = tightBudget / desiredMinTotal;
      minLeft = Math.floor(desiredMinLeft * scale);
      minRight = showStudy ? Math.max(0, tightBudget - minLeft) : 0;
    }
  }

  const autoLeft = safeWidth <= 760 ? 137 : Math.round(Math.max(174, Math.min(264, safeWidth * 0.17)));
  const autoRight = Math.round(Math.max(240, Math.min(490, safeWidth * 0.30)));

  const leftCeiling = Math.max(minLeft, budget - minRight);
  const explorerWidth = Math.max(minLeft, Math.min(requestedLeft || autoLeft, leftCeiling));
  const rightCeiling = Math.max(minRight, budget - explorerWidth);
  const studyWidth = showStudy ? Math.max(minRight, Math.min(requestedRight || autoRight, rightCeiling)) : 0;

  return {
    explorerWidth,
    studyWidth,
    leftLimit: Math.min(panelMax, Math.max(minLeft, budget - studyWidth)),
    rightLimit: Math.min(panelMax, Math.max(minRight, budget - explorerWidth)),
  };
}
