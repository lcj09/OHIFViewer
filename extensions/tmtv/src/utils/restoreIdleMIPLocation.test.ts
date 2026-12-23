import restoreIdleMIPLocation from './restoreIdleMIPLocation';

jest.mock('@cornerstonejs/tools', () => ({
  Enums: { MouseBindings: { Primary: 1 } },
  MIPJumpToClickTool: { toolName: 'MIPJumpToClickTool' },
}));

test.each([undefined, 'MIPJumpToClickTool', 'Zoom', 'WindowLevel', 'TrackballRotate'])(
  'restores click location only when the MIP primary tool is empty (%s)',
  activeTool => {
    const group = {
      hasTool: () => true,
      getActivePrimaryMouseButtonTool: () => activeTool,
      setToolActive: jest.fn(),
    };
    const toolGroupService = { getToolGroup: jest.fn(() => group) };

    restoreIdleMIPLocation(toolGroupService);

    expect(toolGroupService.getToolGroup).toHaveBeenCalledWith('mipToolGroup');
    if (activeTool) {
      expect(group.setToolActive).not.toHaveBeenCalled();
    } else {
      expect(group.setToolActive).toHaveBeenCalledWith('MIPJumpToClickTool', {
        bindings: [{ mouseButton: 1 }],
      });
    }
  }
);

test('ignores an unavailable MIP tool group', () => {
  expect(() => restoreIdleMIPLocation({ getToolGroup: () => undefined })).not.toThrow();
});
