import { BaseVolumeViewport, cache, getEnabledElement, utilities } from '@cornerstonejs/core';
import { annotation, ToolGroupManager, utilities as toolsUtils } from '@cornerstonejs/tools';
import { configureTmtvRoiMeasurement } from './fusionMeasurementText';

jest.mock('@cornerstonejs/core', () => ({
  BaseVolumeViewport: class {},
  cache: { getVolume: jest.fn() },
  getEnabledElement: jest.fn(),
  utilities: {
    getClosestImageId: jest.fn(() => 'pet-slice'),
    getViewportsWithVolumeId: jest.fn(),
    transformWorldToIndexContinuous: jest.fn((_image, point) => point),
    getVolumeId: (targetId: string) => targetId.slice('volumeId:'.length).split('?')[0],
  },
}));

jest.mock('@cornerstonejs/tools', () => ({
  annotation: {
    state: { getAnnotations: jest.fn(), triggerAnnotationModified: jest.fn() },
  },
  Enums: { ChangeTypes: { StatsUpdated: 'StatsUpdated' } },
  ToolGroupManager: { getToolGroupForViewport: jest.fn() },
  utilities: {
    roundNumber: String,
    throttle: jest.fn(fn => fn),
    triggerAnnotationRenderForViewportIds: jest.fn(),
  },
}));

const ctId = 'volumeId:ct?sliceIndex=5';
const petId = 'volumeId:pet?sliceIndex=5';

// 2026-12-16 模拟 CT 为主的融合视口，以及互不相同的 CT、PET 体素和既有缓存。
function setup(toolName: string, primary = 'ct') {
  const ct = { metadata: { Modality: 'CT' }, voxelManager: {}, imageData: {}, value: -300 };
  const pet = {
    metadata: { Modality: 'PT' },
    voxelManager: {},
    imageData: {},
    value: 4.5,
    imageIds: ['pet-first-slice', 'pet-slice'],
    dimensions: [20, 20, 2],
  };
  const imageOf = (id: string) => (id === 'ct' ? ct : id === 'pet' ? pet : undefined);
  jest.mocked(cache.getVolume).mockImplementation(imageOf as never);
  const camera = { viewPlaneNormal: [0, 0, 1], viewUp: [0, -1, 0] };
  const viewport = Object.assign(Object.create(BaseVolumeViewport.prototype), {
    id: 'fusion',
    element: document.createElement('div'),
    getImageData: jest.fn((id = primary) => imageOf(id)),
    getViewReferenceId: ({ volumeId = primary } = {}) => 'volumeId:' + volumeId + '?sliceIndex=5',
    getAllVolumeIds: () => ['ct', 'pet'],
    hasVolumeId: (id: string) => id === 'ct' || id === 'pet',
    getCamera: () => camera,
  });
  const enabled = { viewport, renderingEngine: { id: 'engine' } };
  jest.mocked(getEnabledElement).mockReturnValue(enabled as never);
  jest.mocked(utilities.getViewportsWithVolumeId).mockReturnValue([viewport] as never);
  const ctStats = { Modality: 'CT', mean: -300, area: 8 };
  const data = {
    handles: {
      points: [
        [3, 4, 0],
        [6, 4, 0],
      ],
    },
    cachedStats: { [ctId]: ctStats } as Record<string, { Modality: string; mean?: number }>,
  };
  const roi = { data, metadata: { referencedImageId: 'ct-slice' }, invalidated: false };
  jest.mocked(annotation.state.getAnnotations).mockReturnValue([roi] as never);

  const calculate = jest.fn(function (
    this: { getTargetImageData: (id: string) => typeof pet },
    input
  ) {
    for (const id of Object.keys(input.data.cachedStats)) {
      const image = this.getTargetImageData(id);
      input.data.cachedStats[id] = {
        Modality: image.metadata.Modality,
        area: 8,
        modalityUnit: 'SUV',
        mean: image.value,
        min: 0,
        max: 5,
        stdDev: 1.2,
      };
    }
  });
  const originalGetTargetImageData = jest.fn();
  const tool = {
    configuration: {
      getTextLines: jest.fn<string[], [typeof data, string]>(() => ['Area: 8 mm²']),
    },
    getToolName: () => toolName,
    getTargetId: () => viewport.getViewReferenceId(),
    getReferencedImageId: jest.fn(),
    getTargetImageData: originalGetTargetImageData,
    _calculateCachedStats: calculate,
    renderAnnotation: () => tool.configuration.getTextLines(data, viewport.getViewReferenceId()),
  };
  jest.mocked(ToolGroupManager.getToolGroupForViewport).mockReturnValue({
    getToolInstance: () => tool,
  } as never);
  configureTmtvRoiMeasurement(tool, primary === 'ct');
  return {
    tool,
    viewport,
    enabled,
    camera,
    data,
    roi,
    ctStats,
    pet,
    calculate,
    originalGetTargetImageData,
  };
}

beforeEach(() => jest.clearAllMocks());

it('passes the exact volume ID to a fusion viewport and delegates non-volume targets', () => {
  const { tool, viewport, pet, originalGetTargetImageData } = setup('CircleROI');
  expect(viewport.getImageData()?.metadata.Modality).toBe('CT');
  expect(tool.getTargetImageData(petId)).toBe(pet);
  expect(viewport.getImageData).toHaveBeenLastCalledWith('pet');
  tool.getTargetImageData('imageId:stack-slice');
  expect(originalGetTargetImageData).toHaveBeenCalledWith('imageId:stack-slice');
});

it.each(['CircleROI', 'EllipticalROI', 'PlanarFreehandROI', 'SphereROI', 'RectangleROI'])(
  'recomputes missing PET statistics with the native %s callback and preserves CT',
  async name => {
    const { tool, enabled, viewport, camera, ctStats, data, calculate } = setup(name);
    const render = () => Reflect.apply(tool.renderAnnotation, tool, [enabled]);
    expect(render()).toEqual(['Area: 8 mm²']);
    render();
    await Promise.resolve();

    const [[snapshot, ...args]] = calculate.mock.calls;
    expect(calculate).toHaveBeenCalledTimes(1);
    expect(Object.keys(snapshot.data.cachedStats)).toEqual([petId]);
    expect(snapshot.metadata.referencedImageId).toBe('pet-slice');
    expect(args).toEqual(
      name === 'RectangleROI'
        ? [camera.viewPlaneNormal, camera.viewUp, enabled.renderingEngine, enabled]
        : [viewport, enabled.renderingEngine, enabled]
    );
    expect(data.cachedStats[ctId]).toBe(ctStats);
    expect(data.cachedStats[petId].mean).toBe(4.5);
    expect(render()).toEqual([
      'Area: 8 mm²',
      'Mean: 4.5 SUV',
      'Max: 5 SUV',
      'Min: 0 SUV',
      'Std Dev: 1.2 SUV',
    ]);
    expect(toolsUtils.triggerAnnotationRenderForViewportIds).toHaveBeenCalledWith(['fusion']);
  }
);

it('does not display old PET statistics until the current PET target is recomputed', async () => {
  const { tool, enabled, data } = setup('CircleROI', 'pet');
  data.cachedStats[petId] = { Modality: 'PT', mean: -300 };
  expect(Reflect.apply(tool.renderAnnotation, tool, [enabled])).toEqual([]);
  await Promise.resolve();
  expect(data.cachedStats[petId].mean).toBe(4.5);
  expect(Reflect.apply(tool.renderAnnotation, tool, [enabled])).toEqual(['Area: 8 mm²']);
});

it('looks up the closest ellipse reference at a PET layer midpoint without using an unrelated slice', () => {
  const { tool, viewport, pet } = setup('EllipticalROI', 'pet');
  const point = [3, 4, 0.5];
  const normal = [0, 0, 1];
  expect(tool.getReferencedImageId(viewport, point, normal)).toBe('pet-slice');
  expect(utilities.getClosestImageId).toHaveBeenCalledWith(pet, point, normal, { ignoreSpacing: true });
  jest.mocked(utilities.getClosestImageId).mockClear();
  expect(tool.getReferencedImageId(viewport, [3, 4, 1.51], normal)).toBeUndefined();
  expect(utilities.getClosestImageId).not.toHaveBeenCalled();
});

it('explains missing ellipse values for CT outside its bounds and keeps the valid PET results', async () => {
  const { tool, enabled, data } = setup('EllipticalROI');
  data.cachedStats[ctId] = { Modality: 'CT' };
  const render = () => Reflect.apply(tool.renderAnnotation, tool, [enabled]);
  expect(render()).toEqual(['椭圆超出图像范围']);
  await Promise.resolve();
  expect(render()).toEqual([
    '椭圆超出图像范围',
    'Mean: 4.5 SUV',
    'Max: 5 SUV',
    'Min: 0 SUV',
    'Std Dev: 1.2 SUV',
  ]);
});

it('drops pending work after the viewport or its annotation is removed', async () => {
  const { tool, enabled, calculate, data } = setup('CircleROI');
  Reflect.apply(tool.renderAnnotation, tool, [enabled]);
  jest.mocked(getEnabledElement).mockReturnValueOnce(undefined);
  await Promise.resolve();
  expect(calculate).not.toHaveBeenCalled();
  expect(data.cachedStats[petId]).toBeUndefined();

  Reflect.apply(tool.renderAnnotation, tool, [enabled]);
  jest.mocked(annotation.state.getAnnotations).mockReturnValueOnce([]);
  await Promise.resolve();
  expect(calculate).not.toHaveBeenCalled();
  expect(data.cachedStats[petId]).toBeUndefined();
});
