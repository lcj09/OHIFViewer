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

test('activates an inactive MIP on wheel without a passive listener error', async ({ page }) => {
  const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
  await visitStudy(page, studyInstanceUID, 'tmtv');

  const petCanvas = page.locator('[data-viewportid="ptAXIAL"] canvas').first();
  const mipCanvas = page.locator('[data-viewportid="mipSagittal"] canvas').first();
  const mipPane = page.getByTestId('viewport-pane').filter({ has: mipCanvas });
  await petCanvas.click();
  await expect(mipPane).toHaveAttribute('data-is-active', 'false');

  const passiveErrors: string[] = [];
  page.on('console', message => {
    if (message.text().includes('Unable to preventDefault inside passive event listener')) {
      passiveErrors.push(message.text());
    }
  });
  await mipCanvas.hover();
  await page.mouse.wheel(0, 120);

  await expect(mipPane).toHaveAttribute('data-is-active', 'true');
  expect(passiveErrors).toEqual([]);
});
