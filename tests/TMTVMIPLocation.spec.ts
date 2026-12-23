import { expect, test, visitStudy } from './utils';

test('switches the MIP left button between location and other tools', async ({ page }) => {
  const studyInstanceUID = '1.2.840.113619.2.290.3.3767434740.226.1600859119.501';
  await visitStudy(page, studyInstanceUID, 'tmtv');
  await page.getByTestId('TmtvLayout').getByRole('button').click();
  await page.getByText('Axial', { exact: true }).click();
  await expect(page.locator('[data-viewportid="mipSagittal"] canvas').first()).toBeVisible();

  const location = page.getByTestId('MIPJumpToClickTool');
  const locateButton = location.getByRole('button', { name: '定位', exact: true });
  const crosshairs = page.getByTestId('Crosshairs').getByRole('button');
  const zoom = page.getByTestId('Zoom').getByRole('button');
  const pan = page.getByTestId('Pan').getByRole('button');

  await expect(location).toHaveAttribute('data-active', 'true');
  await zoom.click();
  await expect(location).toHaveAttribute('data-active', 'false');
  await locateButton.click();
  await expect(location).toHaveAttribute('data-active', 'true');
  await pan.click();
  await expect(location).toHaveAttribute('data-active', 'false');

  await crosshairs.click();
  await expect(location).toHaveAttribute('data-active', 'false');
  await crosshairs.click();
  await expect(location).toHaveAttribute('data-active', 'true');
});
