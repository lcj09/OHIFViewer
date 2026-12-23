export const TMTV_COMPARE_PROTOCOL_ID = '@ohif/extension-tmtv.hangingProtocolModule.ptCTCompare';

// 2026-12-22 功能说明：对比布局共用两次检查的视口身份，分别定义切面和排列方式。
export const COMPARISON_LAYOUTS = [
  { id: 'tmtv-comparison-2x4', title: 'Axial 2×4', orientation: 'axial', rows: 2, columns: 4 },
  {
    id: 'tmtv-comparison-sagittal',
    title: 'Sagittal 2×4',
    orientation: 'sagittal',
    rows: 2,
    columns: 4,
  },
  {
    id: 'tmtv-comparison-coronal',
    title: 'Coronal 2×4',
    orientation: 'coronal',
    rows: 2,
    columns: 4,
  },
  { id: 'tmtv-comparison-4x2', title: 'Axial 4×2', orientation: 'axial', rows: 4, columns: 2 },
] as const;
