import getDefaultFusionColormap, { HOT_METAL_STYLE_NAME } from './getDefaultFusionColormap';

describe('default TMTV fusion palette', () => {
  it.each([
    { SeriesDescription: 'PET Brain' },
    { SeriesDescription: 'PET 脑部' },
    { images: [{ ProtocolName: 'Brain PET' }] },
    { instances: [{ BodyPartExamined: 'HEAD' }] },
  ])('chooses HotMetal for brain series %o', series => {
    expect(getDefaultFusionColormap(series).name).toBe(HOT_METAL_STYLE_NAME);
  });

  it.each([
    undefined,
    { SeriesDescription: 'PET WB', ProtocolName: 'Brain', BodyPartExamined: 'HEAD' },
    { SeriesDescription: 'PET Pelvis Delay' },
    { SeriesDescription: 'PET Head & Neck', BodyPartExamined: 'HEAD' },
  ])('keeps Red Hot for non-brain or unknown series %o', series => {
    expect(getDefaultFusionColormap(series).name).toBe('red_hot');
  });
});
