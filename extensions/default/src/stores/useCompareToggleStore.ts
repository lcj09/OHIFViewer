import { create } from 'zustand';

/**
 * 2026-12-24 功能说明：保存完整对比网格和两侧放大的视口 ID，空 ID 表示该侧为展开状态。
 */
type CompareToggleState = {
  savedGridState: any | null;
  leftOneUpViewportId: string | null;
  rightOneUpViewportId: string | null;
  reset: () => void;
};

export const useCompareToggleStore = create<CompareToggleState>(set => ({
  savedGridState: null,
  leftOneUpViewportId: null,
  rightOneUpViewportId: null,
  reset: () =>
    set({
      savedGridState: null,
      leftOneUpViewportId: null,
      rightOneUpViewportId: null,
    }),
}));
