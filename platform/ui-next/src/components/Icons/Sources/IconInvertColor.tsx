import React from 'react';
import type { IconProps } from '../types';

// 2026-12-03 功能说明：反色图标 - 半填充圆形（来源：桌面 反色.svg）
// 用于基础查看器工具栏"反色"按钮（灰度反转），fill="currentColor" 使图标
// 继承文字颜色，适配深色/浅色主题。
export const IconInvertColor = (props: IconProps) => (
  <svg
    // 2026-12-03 功能说明：显式 28px 尺寸与标准工具图标（Tools.tsx）一致，
    // 无 CSS 尺寸类时兜底，保证工具栏按钮和文字对齐；有 className 时 CSS 优先。
    width="28px"
    height="28px"
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 1024 1024"
    {...props}
  >
    <path
      fill="currentColor"
      d="M512 149.333333a362.666667 362.666667 0 0 0 0 725.333334v-725.333334z m0 810.666667C264.576 960 64 759.424 64 512S264.576 64 512 64 960 264.576 960 512 759.424 960 512 960z"
    />
  </svg>
);

export default IconInvertColor;
