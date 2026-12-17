import { getSphereVoxelSelection, sampleCircleVoxels } from './roiVoxelSampling';

type Point3 = [number, number, number];
const dot = (a: number[], b: number[]) => a.reduce((sum, value, axis) => sum + value * b[axis], 0);
const subtract = (a: number[], b: number[]) => a.map((value, axis) => value - b[axis]);

// 2026-12-17 用已知物理变换和真实体素索引构建测试体积。
function makeImage(spacing: Point3, rotated = false) {
  const axes: Point3[] = rotated
    ? [
        [0, 1, 0],
        [-1, 0, 0],
        [0, 0, 1],
      ]
    : [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ];
  const dimensions: Point3 = [16, 15, 13];
  const origin = [7, -23, 41];
  const imageData = {
    getSpacing: () => spacing,
    getDirection: () => axes.flat(),
    indexToWorld: (point: Point3) =>
      origin.map(
        (offset, component) =>
          offset +
          point.reduce((sum, index, axis) => sum + index * spacing[axis] * axes[axis][component], 0)
      ) as Point3,
    worldToIndex: (world: Point3) =>
      axes.map((axis, i) => dot(subtract(world, origin), axis) / spacing[i]) as Point3,
  };
  const voxels: { ijk: Point3; world: Point3; index: number }[] = [];
  for (let k = 0; k < dimensions[2]; k++) {
    for (let j = 0; j < dimensions[1]; j++) {
      for (let i = 0; i < dimensions[0]; i++) {
        const ijk: Point3 = [i, j, k];
        voxels.push({ ijk, world: imageData.indexToWorld(ijk), index: voxels.length });
      }
    }
  }
  const voxelManager = {
    toIndex: ([i, j, k]: Point3) => i + dimensions[0] * (j + dimensions[1] * k),
    getAtIndex: (index: number) => {
      if (index < 0 || index >= voxels.length) throw new Error('Out of bounds');
      return index * 0.5 - 100;
    },
  };
  return { imageData, dimensions, axes, voxels, voxelManager };
}

it.each<[string, Point3]>([
  ['axial', [0, 0, 1]],
  ['coronal', [0, -1, 0]],
  ['sagittal', [1, 0, 0]],
  ['oblique', [1, 2, 3]],
])('matches a brute-force circle voxel selection in the %s plane', (_label, normal) => {
  const spacing: Point3 = [1, 2, 3];
  const volume = makeImage(spacing, true);
  const center = volume.imageData.indexToWorld([6, 5, 5]);
  const axis: Point3 = normal[2] ? [normal[1] || 1, -normal[0], 0] : [0, 0, 1];
  const radius = 4.2;
  const edge = center.map((value, i) => value + (radius * axis[i]) / Math.hypot(...axis)) as Point3;
  const unitNormal = normal.map(value => value / Math.hypot(...normal));
  const thickness = volume.axes.reduce(
    (sum, direction, i) => sum + Math.abs(dot(direction, unitNormal)) * spacing[i],
    0
  );
  const expected = volume.voxels
    .filter(({ world }) => {
      const delta = subtract(world, center);
      const depth = dot(delta, unitNormal);
      const projection = delta.map((value, i) => value - depth * unitNormal[i]);
      return Math.abs(depth) < thickness * (1 - 1e-5) && Math.hypot(...projection) <= radius + 1e-7;
    })
    .map(voxel => voxel.index);

  const indices: number[] = [];
  const samples = sampleCircleVoxels({
    ...volume,
    points: [center, edge],
    normal,
    storePointData: true,
    onSample: ({ index }) => indices.push(index),
  });
  expect(expected.length).toBeGreaterThan(0);
  expect(indices.sort((a, b) => a - b)).toEqual(expected);
  expect(samples).toHaveLength(expected.length);
  expect(samples[0].value).toEqual(volume.voxelManager.getAtIndex(samples[0].index));
});

it.each<[Point3, number]>([
  [[1, 1, 2], 125],
  [[2, 1, 2], 61],
])('selects the full 4 mm sphere on a %j mm grid', (spacing, count) => {
  const { imageData, dimensions, voxels } = makeImage(spacing, true);
  const center = imageData.indexToWorld([6, 5, 5]);
  const edge: Point3 = [center[0] + 4, center[1], center[2]];
  const selection = getSphereVoxelSelection([center, edge], imageData, dimensions);
  const actual = voxels
    .filter(
      ({ ijk, world }) =>
        selection.boundsIJK.every(([min, max], i) => ijk[i] >= min && ijk[i] <= max) &&
        selection.isInObject(world)
    )
    .map(voxel => voxel.index);
  const expected = voxels
    .filter(({ world }) => Math.hypot(...subtract(world, center)) <= 4)
    .map(voxel => voxel.index);
  expect(actual).toEqual(expected);
  expect(actual).toHaveLength(count);
});

it('clips the sphere at the edge of the volume and rejects a zero radius', () => {
  const { imageData, dimensions } = makeImage([1, 1, 2]);
  const center = imageData.indexToWorld([0, 0, 0]);
  const edge = imageData.indexToWorld([4, 0, 0]);
  expect(getSphereVoxelSelection([center, edge], imageData, dimensions).boundsIJK).toEqual([
    [0, 4],
    [0, 4],
    [0, 2],
  ]);
  expect(getSphereVoxelSelection([center, center], imageData, dimensions)).toBeUndefined();
});
