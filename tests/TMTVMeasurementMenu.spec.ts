import { expect, test, visitStudy } from './utils';

test('closes the measurement menu as soon as the viewport is pressed', async ({ page }) => {
  const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
  await visitStudy(page, studyInstanceUID, 'tmtv');

  const measurementButton = page
    .getByTestId('MeasurementTools')
    .getByRole('button', { name: '测量' });
  const lengthTool = page.getByRole('button', { name: /Length$/ });
  const viewportCanvas = page.locator('[data-viewportid="ptAXIAL"] canvas').first();
  await expect(viewportCanvas).toBeVisible();
  await measurementButton.click();
  await lengthTool.click();
  await expect(lengthTool).toBeVisible();

  await viewportCanvas.hover();
  await page.mouse.down();
  try {
    await expect(lengthTool).toBeHidden();
  } finally {
    await page.mouse.up();
  }
});
