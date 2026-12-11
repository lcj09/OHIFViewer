import { isBrainPetSeries } from './defaultPetVoiRange';

export const HOT_METAL_STYLE_NAME = 'tmtv_hot_metal';

/** 2026-12-10 功能说明：按融合视口实际使用的 PET 序列选择色表，优先采用序列名称中的部位信息。 */
export default function getDefaultFusionColormap(series?: Parameters<typeof isBrainPetSeries>[0]) {
  return {
    name: isBrainPetSeries(series) ? HOT_METAL_STYLE_NAME : 'red_hot',
    opacity: [
      { value: 0, opacity: 0 },
      { value: 0.05, opacity: 0.88 },
      { value: 1, opacity: 0.95 },
    ],
  };
}
