import { getEllipseArea, getPolygonArea, getRectangleArea } from './measurementArea';

type Point3 = [number, number, number];

describe.each([
  [1, 1, 2],
  [2, 1, 3],
])('planar ROI area with image spacing %s × %s × %s mm', (dx, dy, dz) => {
  const imageData = {
    worldToIndex: ([x, y, z]: Point3) => [(x - 3) / dx, (y + 2) / dy, (z - 1) / dz],
  };
  const calibration = { scale: 1 / dx, scaleY: 1 / dy, scaleZ: 1 / dz };

  it('uses the adjacent sides without snapping rectangle coordinates to voxels', () => {
    const corners: Point3[] = [
      [6.2, 10.4, 6],
      [14.2, 10.4, 6],
      [6.2, 6.4, 6],
      [14.2, 6.4, 6],
    ];
    expect(getRectangleArea(corners, imageData, calibration)).toBeCloseTo(32, 10);
  });

  it('uses the same physical diameters for an ellipse in an oblique plane', () => {
    const q = Math.SQRT1_2;
    const handles: Point3[] = [
      [10, 10 + 2 * q, 8 + 2 * q],
      [10, 10 - 2 * q, 8 - 2 * q],
      [4, 10, 8],
      [16, 10, 8],
    ];
    expect(getEllipseArea(handles, imageData, calibration)).toBeCloseTo(12 * Math.PI, 10);
  });

  it('measures a concave closed polygon in either winding direction', () => {
    const vertices: Point3[] = [
      [5, 10, 10],
      [11, 10, 10],
      [11, 14, 10],
      [8, 12, 10],
      [5, 14, 10],
    ];
    expect(getPolygonArea(vertices, imageData, calibration)).toBeCloseTo(18, 10);
    expect(getPolygonArea([...vertices].reverse(), imageData, calibration)).toBeCloseTo(18, 10);
    expect(getPolygonArea([...vertices, vertices[0]], imageData, calibration)).toBeCloseTo(18, 10);
  });
});

it('does not produce an area from incomplete handles or invalid calibration', () => {
  const imageData = { worldToIndex: jest.fn((point: Point3) => point) };
  const calibration = { scale: 1, scaleY: 1, scaleZ: 1 };
  const valid: Point3[] = [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 0],
  ];
  expect(getRectangleArea(valid.slice(0, 3), imageData, calibration)).toBeUndefined();
  expect(getEllipseArea(valid, imageData, { ...calibration, scaleY: 0 })).toBeUndefined();
  expect(getPolygonArea([[NaN, 0, 0], ...valid], imageData, calibration)).toBeUndefined();
  expect(imageData.worldToIndex).not.toHaveBeenCalled();
});
