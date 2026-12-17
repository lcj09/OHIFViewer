import { getEllipseArea, getPolygonArea, getRectangleArea } from './measurementArea';
import { sampleCircleVoxels } from './roiVoxelSampling';

// 2026-12-17 为基础查看器和 TMTV 提供统一的 ROI 面积算法及圆形物理平面取样。
export const roiMeasurementConfiguration = {
  EllipticalROI: { getCalibratedArea: getEllipseArea },
  RectangleROI: { getCalibratedArea: getRectangleArea },
  PlanarFreehandROI: { getCalibratedArea: getPolygonArea },
  CircleROI: { sampleCircleVoxels, roiSamplingVersion: 1 },
};
