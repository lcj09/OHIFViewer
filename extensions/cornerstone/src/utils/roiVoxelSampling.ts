type Point3 = [number, number, number];
type Bounds = [number, number];
type ImageData = {
  getSpacing?(): ArrayLike<number>;
  getDirection?(): ArrayLike<number>;
  worldToIndex?(point: Point3): ArrayLike<number>;
  indexToWorld?(point: Point3): ArrayLike<number>;
};
type Sample = { value: number | number[]; index: number; pointIJK: Point3; pointLPS: Point3 };

function isPoint(point?: ArrayLike<number>): point is Point3 {
  return (
    point?.length === 3 &&
    Number.isFinite(point[0]) &&
    Number.isFinite(point[1]) &&
    Number.isFinite(point[2])
  );
}

function clippedBounds(center: number, extent: number, size: number): Bounds {
  return [Math.max(0, Math.ceil(center - extent)), Math.min(size - 1, Math.floor(center + extent))];
}

/** 2026-12-17 以中心手柄和边缘手柄确定真实半径，并把候选索引范围裁剪到目标体积。 */
function getRadialGeometry(points: Point3[], imageData: ImageData, dimensions: Point3) {
  const [center, edge] = points ?? [];
  const spacing = imageData?.getSpacing?.();
  if (
    !isPoint(center) ||
    !isPoint(edge) ||
    !isPoint(spacing) ||
    Array.from(spacing).some(value => value <= 0) ||
    !isPoint(dimensions) ||
    dimensions.some(value => !Number.isInteger(value) || value <= 0) ||
    !imageData.worldToIndex
  ) {
    return;
  }
  const centerIJK = imageData.worldToIndex(center);
  const radius = Math.hypot(edge[0] - center[0], edge[1] - center[1], edge[2] - center[2]);
  if (!isPoint(centerIJK) || !Number.isFinite(radius)) return;

  return { center, centerIJK, radius, spacing };
}

/** 2026-12-17 构造球体范围和成员判定，保持真实球心、半径及各轴的物理间距。 */
export function getSphereVoxelSelection(
  points: Point3[],
  imageData: ImageData,
  dimensions: Point3
) {
  const geometry = getRadialGeometry(points, imageData, dimensions);
  if (!geometry || geometry.radius <= 0) return;
  const { center, centerIJK, radius, spacing } = geometry;
  const tolerance = Math.max(radius, 1) * 1e-5;
  const limit = (radius + tolerance) ** 2;

  return {
    boundsIJK: [0, 1, 2].map(axis =>
      clippedBounds(centerIJK[axis], (radius + tolerance) / spacing[axis], dimensions[axis])
    ) as [Bounds, Bounds, Bounds],
    isInObject: (point: ArrayLike<number>) =>
      (point[0] - center[0]) ** 2 + (point[1] - center[1]) ** 2 + (point[2] - center[2]) ** 2 <=
      limit,
  };
}

/** 2026-12-17 依照 Cornerstone3D Rule M 在标注物理平面取样，沿法向裁剪为薄层，避免扫描整个包围盒。 */
export function sampleCircleVoxels({
  points,
  normal,
  referencePlaneThickness,
  imageData,
  dimensions,
  voxelManager,
  onSample,
  storePointData,
}: {
  points: Point3[];
  normal: Point3;
  referencePlaneThickness?: number;
  imageData: ImageData;
  dimensions: Point3;
  voxelManager: { toIndex(point: Point3): number; getAtIndex(index: number): number | number[] };
  onSample: (sample: Sample) => void;
  storePointData: boolean;
}): Sample[] {
  const samples: Sample[] = [];
  const geometry = getRadialGeometry(points, imageData, dimensions);
  const direction = imageData?.getDirection?.();
  const normalLength = isPoint(normal) ? Math.hypot(...normal) : 0;
  if (
    !geometry ||
    geometry.radius <= 0 ||
    !normalLength ||
    !direction ||
    direction.length !== 9 ||
    !Array.from(direction).every(Number.isFinite) ||
    !imageData.indexToWorld
  ) {
    return samples;
  }

  const { centerIJK, radius, spacing } = geometry;
  const normalProjection = [0, 3, 6].map(
    index =>
      (direction[index] * normal[0] +
        direction[index + 1] * normal[1] +
        direction[index + 2] * normal[2]) /
      normalLength
  );
  const depthStep = normalProjection.map((projection, axis) => projection * spacing[axis]);
  const voxelThickness = depthStep.reduce((sum, step) => sum + Math.abs(step), 0);
  if (!voxelThickness) return samples;
  const thickness =
    Number.isFinite(referencePlaneThickness) && referencePlaneThickness > 0
      ? referencePlaneThickness
      : voxelThickness;
  const halfDepth = (thickness + voxelThickness) / 2 - voxelThickness * 1e-5;
  const paddedRadius = radius + Math.max(radius, 1) * 1e-5;
  const radiusSquared = paddedRadius ** 2;
  const bounds = normalProjection.map((projection, axis) => {
    const planarExtent = paddedRadius * Math.sqrt(Math.max(0, 1 - projection ** 2));
    const extent = (planarExtent + halfDepth * Math.abs(projection)) / spacing[axis];
    return clippedBounds(centerIJK[axis], extent, dimensions[axis]);
  });

  // 沿法向变化最快的索引轴解出每列的深度范围，只遍历薄层内的候选体素。
  const depthAxis = depthStep.reduce(
    (best, step, axis) => (Math.abs(step) > Math.abs(depthStep[best]) ? axis : best),
    0
  );
  const rowAxis = (depthAxis + 1) % 3;
  const columnAxis = (depthAxis + 2) % 3;
  const ijk: Point3 = [0, 0, 0];
  for (let row = bounds[rowAxis][0]; row <= bounds[rowAxis][1]; row++) {
    ijk[rowAxis] = row;
    const rowDelta = row - centerIJK[rowAxis];
    for (let col = bounds[columnAxis][0]; col <= bounds[columnAxis][1]; col++) {
      ijk[columnAxis] = col;
      const colDelta = col - centerIJK[columnAxis];
      const depthOffset = rowDelta * depthStep[rowAxis] + colDelta * depthStep[columnAxis];
      const depthCenter = centerIJK[depthAxis] - depthOffset / depthStep[depthAxis];
      const depthExtent = halfDepth / Math.abs(depthStep[depthAxis]);
      const first = Math.max(bounds[depthAxis][0], Math.ceil(depthCenter - depthExtent));
      const last = Math.min(bounds[depthAxis][1], Math.floor(depthCenter + depthExtent));
      const planeDistanceSquared =
        (rowDelta * spacing[rowAxis]) ** 2 + (colDelta * spacing[columnAxis]) ** 2;
      for (let indexDepth = first; indexDepth <= last; indexDepth++) {
        const delta = indexDepth - centerIJK[depthAxis];
        const depth = delta * depthStep[depthAxis] + depthOffset;
        const projectedDistanceSquared =
          planeDistanceSquared + (delta * spacing[depthAxis]) ** 2 - depth ** 2;
        if (Math.abs(depth) >= halfDepth || projectedDistanceSquared > radiusSquared) continue;

        ijk[depthAxis] = indexDepth;
        const index = voxelManager.toIndex(ijk);
        const sample = {
          index,
          value: voxelManager.getAtIndex(index),
          pointIJK: [...ijk] as Point3,
          pointLPS: Array.from(imageData.indexToWorld(ijk)) as Point3,
        };
        if (storePointData) samples.push(sample);
        onSample(sample);
      }
    }
  }
  return samples;
}
