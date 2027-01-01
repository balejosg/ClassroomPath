import { test, expect } from './fixtures/base-test';
import { createTestUser, registerUser, requestFreeClassroomSignup } from './fixtures/test-utils';

test.describe('Happy Path: User Registration & Onboarding', () => {
  test('should allow a new user to register and request the free classroom signup @onboarding @smoke @commit-smoke', async ({
    page,
  }) => {
    const testUser = createTestUser();
    await registerUser(page, testUser);

    await requestFreeClassroomSignup(page, 'E2E Organization');
    await expect(page.getByTestId('onboarding-request-public-center')).toBeVisible();
  });
});
