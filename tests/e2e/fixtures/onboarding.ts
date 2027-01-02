import { expect, type Page } from '@playwright/test';

export async function mockManualSignup(page: Page): Promise<void> {
  await page.route('**/cp/trpc/billing.createManualRequest**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        {
          result: {
            data: {
              requestId: 'bill_req_mocked',
            },
          },
        },
      ]),
    });
  });
}

export async function requestFreeClassroomSignup(page: Page, orgName: string): Promise<void> {
  await mockManualSignup(page);
  await page.getByTestId('onboarding-choose-school').click({ timeout: 15000 });
  await page.getByTestId('onboarding-org-name').waitFor({ state: 'visible', timeout: 15000 });
  await page.getByTestId('onboarding-org-name').fill(orgName);
  await expect(page.getByTestId('onboarding-classrooms')).toHaveValue('1');
  if (process.env.CP_BILLING_MODE === 'manual_only') {
    await expect(page.getByTestId('onboarding-start-annual')).toHaveCount(0);
  }
  await page.getByTestId('onboarding-request-public-center').click();
  await expect(
    page.getByText(
      'Solicitud enviada. La revisamos a mano y te avisaremos por correo en 24–48 h laborables.'
    )
  ).toBeVisible({ timeout: 15000 });
}

export async function completeOrgOnboarding(page: Page, orgName: string): Promise<void> {
  await requestFreeClassroomSignup(page, orgName);
}

export async function selectWaitForInvite(page: Page): Promise<void> {
  await page.getByTestId('onboarding-choose-teacher').click({ timeout: 15000 });
  await page.getByTestId('onboarding-wait-invite').waitFor({ state: 'visible', timeout: 15000 });

  const orgSelect = page.getByTestId('onboarding-target-org');
  await orgSelect.waitFor({ state: 'visible', timeout: 15000 });
  const optionCount = await orgSelect.locator('option').count();
  if (optionCount > 1) {
    await orgSelect.selectOption({ index: 1 });
  }

  await page.getByTestId('onboarding-wait-invite').click();
}
