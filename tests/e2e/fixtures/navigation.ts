import type { Page } from '@playwright/test';

import { waitForNetworkIdle } from './waiters';

export async function goToDashboard(page: Page): Promise<void> {
  await page
    .getByRole('button', { name: 'Vista general' })
    .or(page.getByRole('button', { name: 'Mi panel' }))
    .click();
  await waitForNetworkIdle(page);
}

export async function goToOrganization(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Usuarios y roles' }).click();
  await waitForNetworkIdle(page);
}
