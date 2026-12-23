import { Enums, MIPJumpToClickTool } from '@cornerstonejs/tools';

/** 2026-12-23 功能说明：十字线退出时，仅在 MIP 左键空闲的情况下恢复默认点击定位。 */
export default function restoreIdleMIPLocation(toolGroupService): void {
  const group = toolGroupService?.getToolGroup('mipToolGroup');
  const toolName = MIPJumpToClickTool.toolName;
  if (group?.hasTool(toolName) && !group.getActivePrimaryMouseButtonTool()) {
    group.setToolActive(toolName, { bindings: [{ mouseButton: Enums.MouseBindings.Primary }] });
  }
}
