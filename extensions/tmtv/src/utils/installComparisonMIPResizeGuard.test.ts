import installComparisonMIPResizeGuard from './installComparisonMIPResizeGuard';

describe('comparison MIP resize guard', () => {
  it.each([640, 320])('redraws PET after restore without reapplying its slice reference (canvas %s)', width => {
    const pet = {
      id: 'baselinePTAxial',
      canvas: { clientWidth: 320, clientHeight: 240, width, height: width * 0.75 },
      sWidth: 640,
      sHeight: 480,
    };
    const other = {
      id: 'followupPTAxial',
      canvas: { clientWidth: 320, clientHeight: 240, width: 320, height: 240 },
      sWidth: 320,
      sHeight: 240,
    };
    const context = {
      contextPool: {},
      _resizeVTKViewports: jest.fn(() => {
        if (width === 320) return;
        pet.sWidth = 320;
        pet.sHeight = 240;
      }),
      _resize: jest.fn(),
    };
    const service = {
      renderingEngine: {
        _implementation: context,
        getViewports: () => [pet, other],
        renderViewports: jest.fn(),
      },
      _getPositionPresentation: jest.fn(() => ({ viewReference: { referencedImageId: 'pet-slice' } })),
      setPresentations: jest.fn(),
      performResize: jest.fn(),
    };
    const guard = installComparisonMIPResizeGuard(
      { services: { cornerstoneViewportService: service } }, () => true
    );
    try {
      service.performResize();
      expect(context._resizeVTKViewports).toHaveBeenCalledWith([pet], true, false);
      expect(pet.sWidth).toBe(320);
      expect(pet.sHeight).toBe(240);
      if (width === 320) expect(context._resize).toHaveBeenCalledWith([pet]);
      expect(service.setPresentations).not.toHaveBeenCalled();
      expect(service.renderingEngine.renderViewports).toHaveBeenCalledWith([pet.id]);
    } finally {
      guard.dispose();
    }
  });
  it('restores the presentation and redraws only the canvas whose pixel size changed', () => {
    const baseline = {
      id: 'baselineCTAxial', canvas: { clientWidth: 640, clientHeight: 480, width: 320, height: 240 },
    };
    const followup = {
      id: 'followupCTAxial', canvas: { clientWidth: 320, clientHeight: 240, width: 320, height: 240 },
    };
    const context = { contextPool: {}, _resizeVTKViewports: jest.fn(), _animationFrameSet: false };
    const engine = {
      _implementation: context,
      getViewports: () => [baseline, followup],
      renderViewports: jest.fn(),
    };
    const viewportService = {
      renderingEngine: engine,
      _getPositionPresentation: jest.fn(() => ({ viewReference: { sliceIndex: 2 } })),
      setPresentations: jest.fn(),
      getCornerstoneViewport: jest.fn(),
      performResize: jest.fn(),
    };
    const original = viewportService.performResize;
    const guard = installComparisonMIPResizeGuard(
      { services: { cornerstoneViewportService: viewportService } }, () => true
    );
    try {
      viewportService.performResize();
      expect(context._resizeVTKViewports).toHaveBeenCalledWith([baseline], true, false);
      expect(engine.renderViewports).toHaveBeenCalledWith([baseline.id]);
      expect(viewportService.setPresentations).toHaveBeenCalledTimes(1);
      expect(viewportService.setPresentations).toHaveBeenCalledWith(baseline.id, {
        positionPresentation: { viewReference: {} },
      });
      expect(original).not.toHaveBeenCalled();
      baseline.canvas.width = 640;
      baseline.canvas.height = 480;
      viewportService.performResize();
      expect(engine.renderViewports).toHaveBeenCalledTimes(1);

      baseline.canvas.clientWidth = 720;
      context._animationFrameSet = true;
      const requestFrame = jest.spyOn(window, 'requestAnimationFrame').mockReturnValue(27);
      const cancelFrame = jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
      try {
        viewportService.performResize();
        viewportService.performResize();
        expect(requestFrame).toHaveBeenCalledTimes(1);
        expect(engine.renderViewports).toHaveBeenCalledTimes(1);
        guard.dispose();
        expect(cancelFrame).toHaveBeenCalledWith(27);
      } finally {
        requestFrame.mockRestore();
        cancelFrame.mockRestore();
      }
    } finally {
      guard.dispose();
    }
  });
  const makeViewport = focalPoint => {
    let camera = {
      focalPoint: [...focalPoint],
      position: [focalPoint[0] + 500, focalPoint[1], focalPoint[2]],
      viewUp: [0, 0, 1],
      viewPlaneNormal: [1, 0, 0],
      parallelScale: 200,
    };
    return {
      getActors: (): { referencedId: string }[] => [],
      getCamera: () => camera,
      setCamera: jest.fn(update => (camera = { ...camera, ...update })),
      render: jest.fn(),
      corruptForResize: () => {
        camera = { ...camera, focalPoint: [500, focalPoint[1], focalPoint[2]], parallelScale: 300 };
      },
    };
  };

  it('restores MIP transforms after the deferred resize implementation and preserves new scale', () => {
    const baseline = makeViewport([1, 2, 3]);
    const followup = makeViewport([-1, -145, -104]);
    const synchronizer = { isDisabled: () => false, setEnabled: jest.fn() };
    const viewportService = {
      getCornerstoneViewport: id =>
        id === 'baselineMIPSagittal' ? baseline : id === 'followupMIPSagittal' ? followup : null,
      performResize: jest.fn(() => {
        baseline.corruptForResize();
        followup.corruptForResize();
      }),
    };
    const originalPerformResize = viewportService.performResize;
    const guard = installComparisonMIPResizeGuard(
      {
        services: {
          cornerstoneViewportService: viewportService,
          syncGroupService: { getSynchronizersForViewport: () => [synchronizer] },
        },
      },
      () => true
    );

    viewportService.performResize();

    expect(baseline.getCamera()).toMatchObject({ focalPoint: [1, 2, 3], parallelScale: 300 });
    expect(followup.getCamera()).toMatchObject({
      focalPoint: [-1, -145, -104],
      parallelScale: 300,
    });
    expect(synchronizer.setEnabled.mock.calls).toEqual([[false], [true]]);
    guard.dispose();
    expect(viewportService.performResize).toBe(originalPerformResize);
  });

  it('restores a rebuilt viewport only when it still contains the same volume actor', () => {
    let viewport = makeViewport([-1, -145, -104]);
    viewport.getActors = () => [{ referencedId: 'followup-PT' }];
    const viewportService = {
      getCornerstoneViewport: id => (id === 'followupMIPSagittal' ? viewport : null),
      performResize: jest.fn(),
    };
    const guard = installComparisonMIPResizeGuard(
      { services: { cornerstoneViewportService: viewportService } },
      () => true
    );
    guard.capture();

    viewport = makeViewport([500, -145, -104]);
    viewport.getActors = () => [{ referencedId: 'followup-PT' }];
    guard.restore();
    expect(viewport.getCamera().focalPoint).toEqual([-1, -145, -104]);

    viewport = makeViewport([900, 10, 20]);
    viewport.getActors = () => [{ referencedId: 'replacement-PT' }];
    guard.restore();
    expect(viewport.getCamera().focalPoint).toEqual([900, 10, 20]);
  });

  it('does not intervene outside comparison and restores resources when resize throws', () => {
    const viewport = makeViewport([1, 2, 3]);
    const synchronizer = { isDisabled: () => false, setEnabled: jest.fn() };
    let active = false;
    const failure = new Error('resize failed');
    const viewportService = {
      getCornerstoneViewport: () => viewport,
      performResize: jest.fn(() => {
        viewport.corruptForResize();
        throw failure;
      }),
    };
    installComparisonMIPResizeGuard(
      {
        services: {
          cornerstoneViewportService: viewportService,
          syncGroupService: { getSynchronizersForViewport: () => [synchronizer] },
        },
      },
      () => active
    );

    expect(() => viewportService.performResize()).toThrow(failure);
    expect(synchronizer.setEnabled).not.toHaveBeenCalled();
    viewport.setCamera({ focalPoint: [1, 2, 3] });
    active = true;
    expect(() => viewportService.performResize()).toThrow(failure);
    expect(viewport.getCamera().focalPoint).toEqual([1, 2, 3]);
    expect(synchronizer.setEnabled.mock.calls).toEqual([[false], [true]]);
  });
});
