import React from 'react';
import type { IconProps } from '../types';

// 2026-12-04 新增：收起面板图标（取自桌面 收起面板.svg）。
// 左侧三行不同长度的横线 + 右侧右向箭头，表示“收起面板”。
// fill="currentColor" 使图标继承文字颜色（SidePanel 中以 text-primary 渲染），适配深色/浅色主题。
// 显式 20px 与被替换的 SidePanelCloseLeft / SidePanelCloseRight 尺寸一致，保证头部行高不变。
export const IconCollapsePanel = (props: IconProps) => (
  <svg
    width="20px"
    height="20px"
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 1024 1024"
    {...props}
  >
    <path
      fill="currentColor"
      d="M153.6 153.6h563.2a51.2 51.2 0 0 1 0 102.4H153.6a51.2 51.2 0 1 1 0-102.4z m0 307.2h358.4a51.2 51.2 0 0 1 0 102.4H153.6a51.2 51.2 0 0 1 0-102.4z m0 307.2h460.8a51.2 51.2 0 0 1 0 102.4H153.6a51.2 51.2 0 0 1 0-102.4z m614.4-256l153.6-153.6v307.2l-153.6-153.6z"
    />
  </svg>
);

export default IconCollapsePanel;
