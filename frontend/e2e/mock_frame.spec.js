import { test, expect } from '@playwright/test';

// mock: 편집 화면(캡컷 배치, 빈 상태) → [가져오기] → ① 영상 올리기 (12-04: 올리기는 ① 화면에서)
test('mock: 빈 편집 화면 → 가져오기 → ① 영상 올리기', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.addInitScript(() => localStorage.clear());
  await page.goto('/');

  // 빈 상태: 상단 바 VIBE CUT, 자료 탭 미디어·캡션, 플레이어, 세부 정보, 타임라인 안내
  await expect(page.locator('.cc-brand')).toContainText('VIBE CUT');
  await expect(page.locator('.cc-tab')).toHaveText(['미디어', '캡션']);
  await expect(page.locator('.cc-head', { hasText: '세부 정보' })).toBeVisible();
  await expect(page.locator('text=여기로 자료를 드래그하여 만들기 시작')).toBeVisible();
  await expect(page.locator('.cc-aistart')).toBeEnabled();         // 첫 화면에 누를 수 없는 큰 버튼이 없게 (12-04)
  await expect(page.locator('.app-steps')).toHaveCount(0);          // 편집 화면은 자기 상단 바만

  // 흐린 도구 → 연동 예정 안내
  await page.locator('.cc-tool').first().click();
  await expect(page.locator('.cc-toast')).toContainText('연동 예정');

  // 가져오기 → ① 영상 올리기 화면 (편집 화면에서는 파일을 올리지 않는다)
  await expect(page.locator('.cc input[type=file]')).toHaveCount(0);
  await page.click('.cc-importbox');
  await expect(page.locator('text=촬영 클립')).toBeVisible();
  // AI 가편집 시작도 ① 영상 올리기로
  await page.goto('/#editor');
  await page.click('.cc-aistart');
  await expect(page.locator('text=촬영 클립')).toBeVisible();
  await expect(page.locator('.app-step.current')).toContainText('① 영상 올리기');
  expect(errors, errors.join(' | ')).toHaveLength(0);
});
