type Point3 = [number, number, number];
type ImageData = { worldToIndex: (point: Point3) => ArrayLike<number> };
type Calibration = { scale: number; scaleY: number; scaleZ: number };

// 2026-12-16 将连续索引转换为校准后的距离坐标，每个轴只应用一次像素间距。
function calibratedPoints(points: Point3[], imageData: ImageData, calibration: Calibration) {
  if (
    !imageData?.worldToIndex ||
    !calibration ||
    !points.every(point => point?.length === 3 && point.every(Number.isFinite))
  ) {
    return;
  }
  const { scale, scaleY, scaleZ } = calibration;
  if (![scale, scaleY, scaleZ].every(value => Number.isFinite(value) && value > 0)) {
    return;
  }

  const result = points.map((point): Point3 => {
    const index = imageData.worldToIndex(point);
    return [index[0] / scale, index[1] / scaleY, index[2] / scaleZ];
  });
  return result.every(point => point.every(Number.isFinite)) ? result : undefined;
}

function subtract(a: Point3, b: Point3): Point3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: Point3, b: Point3): Point3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

// 2026-12-16 用矩形同一角点出发的两条相邻边计算面积。
export function getRectangleArea(points: Point3[], imageData: ImageData, calibration: Calibration) {
  const corners = points?.length === 4 && calibratedPoints(points, imageData, calibration);
  if (!corners) {
    return;
  }
  const [origin, adjacent1, adjacent2] = corners;
  return Math.hypot(...cross(subtract(adjacent1, origin), subtract(adjacent2, origin)));
}

// 2026-12-16 用椭圆两条完整直径的叉积计算面积，适用于各向异性和倾斜切面。
export function getEllipseArea(points: Point3[], imageData: ImageData, calibration: Calibration) {
  const axes = points?.length === 4 && calibratedPoints(points, imageData, calibration);
  if (!axes) {
    return;
  }
  const [bottom, top, left, right] = axes;
  return (Math.PI / 4) * Math.hypot(...cross(subtract(top, bottom), subtract(right, left)));
}

// 2026-12-16 计算闭合平面多边形的面积，沿轮廓累加有向三角形，支持凹多边形。
export function getPolygonArea(points: Point3[], imageData: ImageData, calibration: Calibration) {
  const vertices = points?.length >= 3 && calibratedPoints(points, imageData, calibration);
  if (!vertices) {
    return;
  }
  const [origin] = vertices;
  const areaVector: Point3 = [0, 0, 0];
  for (let i = 1; i < vertices.length - 1; i++) {
    const [x, y, z] = cross(subtract(vertices[i], origin), subtract(vertices[i + 1], origin));
    areaVector[0] += x;
    areaVector[1] += y;
    areaVector[2] += z;
  }
  return Math.hypot(...areaVector) / 2;
}
