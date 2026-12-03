import {test, expect} from '@playwright/test';

test('period, channel, metric, post drill-down and CSV',async({page})=>{
  await page.goto('/');
  await page.getByLabel('Reporting period').selectOption('7');
  await page.getByRole('button',{name:/YouTube Shorts.*Views/}).click();
  await expect(page.getByText('7 of 7 reporting days available')).toBeVisible();
  await page.getByLabel('Chart metric').selectOption('engagedViews');
  await expect(page.getByText(/YouTube Shorts · Daily engaged views/i)).toBeVisible();
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'Export CSV'}).click();
  expect((await download).suggestedFilename()).toBe('sample-social-report-7d.csv');
  await page.getByRole('button',{name:'View all'}).click();
  await page.getByLabel('Search content').fill('nothing matches this title');
  await expect(page.getByText('No posts match your search.')).toBeVisible();
  await page.getByLabel('Search content').fill('');
  await page.getByRole('button',{name:/Details for /}).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('real workspace never renders sample metrics while restoring saved brand',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('signal-brand','brand-1'));
  let release;
  const ready=new Promise(r=>release=r);
  await page.route('**/api/workspace',async route=>{
    await ready;
    await route.fulfill({json:{viewer:'Test viewer',configured:{},brands:[{id:'brand-1',name:'Actual brand',accounts:[]}]}});
  });
  await page.goto('/',{waitUntil:'domcontentloaded'});
  await expect(page.getByText('Opening your workspace…')).toBeVisible();
  await expect(page.getByText('Sample workspace')).toHaveCount(0);
  release();
  await expect(page.getByText('Connect your first social account to see performance here.')).toBeVisible();
  await expect(page.getByRole('button',{name:'Export CSV'})).toHaveCount(0);
});

test.describe('mobile',()=>{
  test.use({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  test('fits viewport and supports tapping a day on the chart',async({page})=>{
    await page.goto('/');
    await expect(page.getByRole('heading',{name:'Performance trend'})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    await page.getByRole('group',{name:/Daily performance/}).tap();
    await expect(page.getByRole('status')).toContainText('views');
  });
  test('a long real workspace fits, stays empty and exposes setup per provider',async({page})=>{
    const name='A'.repeat(90)+String(Date.now()).slice(-10);
    await page.goto('/#connections');
    await page.getByRole('button',{name:'Create workspace',exact:true}).click();
    await page.getByLabel('Brand name').fill(name);
    await page.getByRole('dialog').getByRole('button',{name:'Create workspace'}).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button',{name:'Connect account',exact:true}).first().click();
    await expect(page.getByRole('dialog')).toContainText('Instagram');
    await expect(page.getByRole('button',{name:'Sign in with Zernio'})).toBeVisible();
    await page.getByRole('button',{name:'Close',exact:true}).click();
    await page.getByRole('link',{name:'Overview',exact:true}).click();
    await expect(page.getByText('Connect your first social account to see performance here.')).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  });
});
