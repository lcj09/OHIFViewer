import React from 'react';
import imedicalLogo from '../../../assets/images/imedical-logo.png';

// 2026-12-08 在查询页和查看器页头共用白色透明的 iMedical 标志。
export default function IMedicalLogo() {
  return (
    <img
      src={imedicalLogo}
      alt="iMedical"
      width={180}
      height={32}
      className="h-[18px] w-auto"
      style={{ filter: 'brightness(0) invert(1)' }}
    />
  );
}
