import { cache } from '@cornerstonejs/core';

type InitialState = {
  volumeIds: string[];
  camera: any;
  ranges: Record<string, { lower: number; upper: number }>;
};

const getVolumeIds = viewport =>
  (viewport.getActors?.() || [])
    .map(actor => actor.referencedId || actor.uid)
    .filter(id => ['CT', 'PT'].includes(cache.getVolume(id)?.metadata?.Modality));

/** 2026-12-24 功能说明：按挂片阶段和视口 ID 保存初始相机数值，保留双击重建前的基准。 */
class TMTVComparisonInitialState {
  private snapshots = new Map<string, InitialState>();

  /** 2026-12-24 功能说明：同阶段、同序列的重建视口沿用首次交互前的相机。 */
  capture(viewport: any, stageId?: string): void {
    if (!viewport?.id || this.get(viewport, stageId)) return;
    const volumeIds = getVolumeIds(viewport);
    if (!volumeIds.length) return;
    const camera = viewport.getCamera?.();
    const vectors = ['position', 'focalPoint', 'viewUp', 'viewPlaneNormal'];
    if (
      !camera ||
      !Number.isFinite(camera.parallelScale) ||
      camera.parallelScale <= 0 ||
      vectors.some(
        key =>
          !camera[key] ||
          camera[key].length !== 3 ||
          !Array.from(camera[key]).every(Number.isFinite)
      )
    )
      return;
    const ranges: InitialState['ranges'] = {};
    for (const id of volumeIds) {
      const range = viewport.getProperties?.(id)?.voiRange;
      if (
        !range ||
        !Number.isFinite(range.lower) ||
        !Number.isFinite(range.upper) ||
        range.upper <= range.lower
      )
        return;
      ranges[id] = { lower: range.lower, upper: range.upper };
    }
    // Cornerstone Camera 是数值、布尔值及数组组成的数据对象，不保存内部 vtk 引用。
    this.snapshots.set(JSON.stringify([stageId, viewport.id]), {
      volumeIds,
      camera: JSON.parse(JSON.stringify(camera)),
      ranges,
    });
  }

  /** 2026-12-24 功能说明：校验当前图层顺序与归属，避免跨序列或布局恢复旧相机。 */
  get(viewport: any, stageId?: string): InitialState | undefined {
    if (!viewport?.id) return;
    const snapshot = this.snapshots.get(JSON.stringify([stageId, viewport.id]));
    if (!snapshot) return;
    const ids = getVolumeIds(viewport);
    if (
      snapshot.volumeIds.length !== ids.length ||
      snapshot.volumeIds.some((id, index) => id !== ids[index])
    ) {
      return;
    }
    return snapshot;
  }

  /** 2026-08-31 功能说明：退出模式时丢弃全部初始状态。 */
  clear(): void {
    this.snapshots.clear();
  }
}

export default new TMTVComparisonInitialState();
