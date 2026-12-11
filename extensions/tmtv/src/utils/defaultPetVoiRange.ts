// 2026-12-08 功能说明：统一 TMTV PET、融合 PET 图层和 MIP 的实际 SUV 灰阶端点。
export const DEFAULT_PET_SUV_VOI_RANGE = { lower: 0, upper: 6 } as const;
export const HEAD_SUV_UPPER = 10;

type PetSeriesMetadata = {
  SeriesDescription?: string;
  ProtocolName?: string;
  BodyPartExamined?: string;
  images?: PetSeriesMetadata[];
  instances?: PetSeriesMetadata[];
};

/** 2026-12-10 功能说明：脑部识别优先使用 PET 序列描述，其次使用协议名称和部位标签。 */
export function isBrainPetSeries(series?: PetSeriesMetadata) {
  const instance = series?.images?.[0] ?? series?.instances?.[0];
  const description = series?.SeriesDescription || instance?.SeriesDescription || '';
  const protocol = series?.ProtocolName || instance?.ProtocolName || '';
  const bodyPart = (series?.BodyPartExamined || instance?.BodyPartExamined || '').trim();
  const isNonBrain =
    /\b(?:wb|whole[\s_-]*body|total[\s_-]*body|pelvi[cs]|lower[\s_-]*limbs?|head[\s_&/-]*(?:and[\s_-]*)?neck)\b|全身|盆腔|下肢|头颈/i;
  const isBrain = /\b(?:brain|cerebral)\b|^(?:pet[\s_-]+)?head$|脑|头颅|头部/i;
  const seriesType = [description.trim(), protocol.trim()].find(
    value => isNonBrain.test(value) || isBrain.test(value)
  );
  return seriesType
    ? !isNonBrain.test(seriesType) && isBrain.test(seriesType)
    : /^(?:head|brain|头部|头颅|脑)$/i.test(bodyPart);
}

/** 2026-12-10 功能说明：已完成 SUV 缩放的 PET 按部位返回工具栏预设的实际显示端点。 */
export function getDefaultPetSuvVoiRange(series: PetSeriesMetadata | undefined, suvbw: unknown) {
  if (typeof suvbw !== 'number' || !Number.isFinite(suvbw) || suvbw <= 0) return;
  return isBrainPetSeries(series)
    ? { lower: 0, upper: HEAD_SUV_UPPER }
    : { ...DEFAULT_PET_SUV_VOI_RANGE };
}
