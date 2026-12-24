import { Enums } from '@cornerstonejs/core';

/** 2026-12-24 功能说明：重建视口在影像首帧前发出的相机事件不参与对比同步。 */
export default function isComparisonViewportInitializing(viewport) {
  const status = viewport?.viewportStatus;
  if (!status) return false;
  const { NO_DATA, LOADING, PRE_RENDER } = Enums.ViewportStatus;
  return status === NO_DATA || status === LOADING || status === PRE_RENDER;
}
