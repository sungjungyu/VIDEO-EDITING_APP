import { test, expect } from '@playwright/test';

// mock 모드는 새 틀(위쪽 고정 4단계 + 아래 교체)에서 열리기만 확인한다 (11-15: 실제 모드 우선)
test('mock: 빈 가편집 화면 → [영상 가져오기] → ① 영상 올리기', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.addInitScript(() => localStorage.clear());
  await page.goto('/');
  await expect(page.locator('.app-steps')).toContainText('① 영상 올리기');
  await expect(page.locator('.app-steps')).toContainText('④ 결과 확인');
  await expect(page.locator('text=편집할 영상을 가져와 시작하세요')).toBeVisible();
  await page.click('button:has-text("영상 가져오기")');
  await expect(page.locator('text=촬영 클립')).toBeVisible();
  await expect(page.locator('.app-step.current')).toContainText('① 영상 올리기');
  expect(errors, errors.join(' | ')).toHaveLength(0);
});
