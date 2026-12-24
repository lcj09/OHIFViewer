import getComparisonOneUpLayout from './getComparisonOneUpLayout';

describe('comparison one-up layout', () => {
  it.each([2, 4])('preserves positions on the other side in the %s-column layout', columns => {
    const rows = 8 / columns;
    const viewports = new Map(
      Array.from({ length: 8 }, (_, index) => {
        const column = index % columns;
        const side = column < columns / 2 ? 'Baseline' : 'Follow-up';
        const viewportId = `${side}-${index}`;
        return [viewportId, {
          viewportId,
          x: column / columns,
          y: Math.floor(index / columns) / rows,
          width: 1 / columns,
          height: 1 / rows,
          viewportOptions: { customViewportProps: { tmtvComparisonSide: side } },
          displaySetInstanceUIDs: [`series-${index}`],
        }];
      })
    );
    const full = { layout: { numRows: rows, numCols: columns }, viewports };
    const followupId = `Follow-up-${columns / 2}`;
    const updated = { ...viewports.get(followupId), displaySetInstanceUIDs: ['new-series'] };
    const live = { ...full, viewports: new Map(viewports).set(followupId, updated) };
    const foldLeft = { leftViewportId: 'Baseline-0', rightViewportId: null };
    const folded = getComparisonOneUpLayout(full, live, foldLeft);
    expect(folded.viewports).toHaveLength(5);
    expect(folded.layoutOptions[0]).toEqual({ x: 0, y: 0, width: 0.5, height: 1 });
    folded.viewports.slice(1).forEach((viewport, index) => {
      expect(folded.layoutOptions[index + 1]).toMatchObject({
        x: viewport.x, y: viewport.y, width: viewport.width, height: viewport.height,
      });
    });
    expect(folded.viewports.find(viewport => viewport.viewportId === followupId)).toBe(updated);

    const bothFolded = getComparisonOneUpLayout(full, live, {
      ...foldLeft, rightViewportId: followupId,
    });
    expect(bothFolded.viewports).toHaveLength(2);
    expect(bothFolded.layoutOptions[1]).toEqual({ x: 0.5, y: 0, width: 0.5, height: 1 });

    const rightFolded = getComparisonOneUpLayout(full, live, {
      leftViewportId: null, rightViewportId: followupId,
    });
    const rightIndex = rightFolded.viewports.indexOf(updated);
    expect(rightFolded.layoutOptions[rightIndex]).toEqual(bothFolded.layoutOptions[1]);
    const restored = getComparisonOneUpLayout(full, live, {
      leftViewportId: null, rightViewportId: null,
    });
    expect(restored.viewports).toHaveLength(8);
    expect(restored.viewports.find(viewport => viewport.viewportId === followupId)).toBe(updated);
  });
});
