type Geometry = { x: number; y: number; width: number; height: number };
type CompareViewport = Geometry & {
  viewportId: string;
  viewportOptions: { customViewportProps?: Record<string, unknown> };
};
type Grid<T extends CompareViewport> = {
  viewports: Map<string, T>;
  layout: { numRows: number; numCols: number };
};

/** 2026-12-24 功能说明：仅把折叠侧合并为一个窗格，保留另一侧在原对比布局中的坐标。 */
export default function getComparisonOneUpLayout<T extends CompareViewport>(
  fullGrid: Grid<T>,
  currentGrid: Grid<T>,
  collapsed: { leftViewportId: string | null; rightViewportId: string | null }
) {
  const { leftViewportId, rightViewportId } = collapsed;
  const original = [...fullGrid.viewports.values()];
  const entries = original.flatMap(viewport => {
    const side = viewport.viewportOptions?.customViewportProps?.tmtvComparisonSide;
    const oneUpId =
      side === 'Baseline' ? leftViewportId : side === 'Follow-up' ? rightViewportId : null;
    const live = currentGrid.viewports.get(viewport.viewportId) || viewport;
    if (!oneUpId) {
      const { x, y, width, height } = viewport;
      return [{ viewport: live, geometry: { x, y, width, height } }];
    }
    if (viewport.viewportId !== oneUpId) return [];

    const peers = original.filter(
      item => item.viewportOptions?.customViewportProps?.tmtvComparisonSide === side
    );
    const x = Math.min(...peers.map(item => item.x));
    const y = Math.min(...peers.map(item => item.y));
    const right = Math.max(...peers.map(item => item.x + item.width));
    const bottom = Math.max(...peers.map(item => item.y + item.height));
    return [{ viewport: live, geometry: { x, y, width: right - x, height: bottom - y } }];
  });

  return {
    numRows: leftViewportId && rightViewportId ? 1 : fullGrid.layout.numRows,
    numCols: leftViewportId && rightViewportId ? 2 : fullGrid.layout.numCols,
    viewports: entries.map(entry => entry.viewport),
    layoutOptions: entries.map(entry => entry.geometry),
  };
}
